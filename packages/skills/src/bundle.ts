import {
  isSecretBearingKey,
  isSecretBearingString,
  portableJsonSchemaSchema,
  workspaceOperationSchema,
} from "@onepix/agent-contracts";
import {
  contractVersionSchema,
  pipelineReferenceSchema,
  creationResearchActionSchema,
  toolReferenceSchema,
  type ContractVersion,
} from "@onepix/domain";
import { z } from "zod";

import type {
  SkillManifestV1,
  SkillToolReference,
} from "./manifest.js";

export const MAX_SKILL_BUNDLE_FILES = 256;
export const MAX_SKILL_BUNDLE_BYTES = 4 * 1_024 * 1_024;
export const MAX_SKILL_BUNDLE_TEXT_FILE_BYTES = 256 * 1_024;
export const MAX_SKILL_BUNDLE_ASSET_BYTES = 1 * 1_024 * 1_024;
export const MAX_SKILL_MARKDOWN_BYTES = 64 * 1_024;
export const MAX_SKILL_BUNDLE_PATH_SEGMENTS = 32;

export interface SkillBundleFileV2 {
  readonly content: string;
  readonly encoding: "base64" | "utf8";
  readonly media_type: string;
  readonly path: string;
}

export interface SkillBundleManifestV2 {
  readonly planning?: Omit<SkillManifestV1, "id" | "version" | "schema_version" | "instructions" | "execution">;
  readonly capabilities: readonly string[];
  readonly dependencies: {
    readonly commands: readonly SkillToolReference[];
    readonly skills: readonly SkillToolReference[];
  };
  readonly description: string;
  /** Reusable needs only. Task roots, grants and trial paths belong to the host snapshot. */
  readonly effect_requirements?: {
    readonly schema_version: 1;
    readonly workspace?: { readonly read_operations: readonly import("@onepix/agent-contracts").WorkspaceOperation[]; readonly write_operations: readonly import("@onepix/agent-contracts").WorkspaceOperation[]; readonly write_scope?: "trial-output" };
    readonly research?: { readonly network: { readonly kind: "public_only" }; readonly actions: readonly z.infer<typeof creationResearchActionSchema>[] };
    readonly media?: { readonly commands: readonly SkillToolReference[] };
  };
  readonly execution: SkillExecutionPolicyV2;
  readonly id: string;
  readonly permissions: {
    readonly browser: boolean;
    readonly credential_slots: readonly string[];
    readonly network_hosts: readonly string[];
    readonly scripts: boolean;
    readonly workspace_prefixes: readonly string[];
  };
  readonly schema_version: 2;
  readonly version: ContractVersion;
}

export interface SkillExecutionPolicyV2 {
  readonly completion_artifact_kinds: readonly string[];
  readonly max_retries: number;
  readonly max_turns: number;
  readonly worker_role: string;
}

export interface SkillBundleSourceV2 {
  readonly files: readonly SkillBundleFileV2[];
  readonly manifest: SkillBundleManifestV2;
  readonly schema_version: 2;
}

export interface CompiledSkillBundleV2 {
  readonly bundle_digest: string;
  readonly files: readonly (SkillBundleFileV2 & { readonly digest: string; readonly size_bytes: number })[];
  readonly manifest: SkillBundleManifestV2;
  readonly schema_version: 2;
}

class SkillBundleIngressError extends Error {}

type JsonPrimitive = boolean | null | number | string;
type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };

function serializedBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}

function assertSecretSafeJson(value: JsonValue): void {
  if (typeof value === "string") {
    if (isSecretBearingString(value)) throw new SkillBundleIngressError("Secret-bearing bundle text");
    return;
  }
  if (value === null || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const nested of value) assertSecretSafeJson(nested);
    return;
  }
  for (const [key, nested] of Object.entries(value)) {
    if (isSecretBearingKey(key)) throw new SkillBundleIngressError("Secret-bearing bundle key");
    assertSecretSafeJson(nested);
  }
}

function snapshotJsonValue(value: unknown, stack: WeakSet<object>): JsonValue {
  if (value === null || typeof value === "boolean" || typeof value === "string") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new SkillBundleIngressError("Bundle numbers must be finite");
    return value;
  }
  if (typeof value !== "object" || stack.has(value)) throw new SkillBundleIngressError("Bundle must be JSON data");
  stack.add(value);
  try {
    if (Array.isArray(value)) return value.map((item) => snapshotJsonValue(item, stack));
    if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) {
      throw new SkillBundleIngressError("Bundle objects must be plain");
    }
    const output = Object.create(null) as { [key: string]: JsonValue };
    for (const key of Object.keys(value).sort()) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (descriptor === undefined || !descriptor.enumerable || !("value" in descriptor)) {
        throw new SkillBundleIngressError("Bundle properties must be enumerable data properties");
      }
      output[key] = snapshotJsonValue(descriptor.value, stack);
    }
    return output;
  } finally {
    stack.delete(value);
  }
}

function ownedSnapshot(value: unknown): JsonValue {
  const snapshot = snapshotJsonValue(value, new WeakSet());
  if (serializedBytes(snapshot) > MAX_SKILL_BUNDLE_BYTES * 2) {
    throw new SkillBundleIngressError("Bundle source exceeds byte limit");
  }
  assertSecretSafeJson(snapshot);
  return snapshot;
}

function deepFreeze<T>(value: T, visited = new WeakSet<object>()): T {
  if (value === null || typeof value !== "object" || visited.has(value)) return value;
  visited.add(value);
  for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(value))) {
    if ("value" in descriptor) deepFreeze(descriptor.value, visited);
  }
  return Object.freeze(value);
}

function decodeBase64(value: string): Uint8Array {
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(value)) {
    throw new SkillBundleIngressError("Bundle Base64 content is invalid");
  }
  try {
    const decoded = globalThis.atob(value);
    if (globalThis.btoa(decoded) !== value) throw new SkillBundleIngressError("Bundle Base64 content is non-canonical");
    return Uint8Array.from(decoded, (character) => character.charCodeAt(0));
  } catch {
    throw new SkillBundleIngressError("Bundle Base64 content is invalid");
  }
}

function decodedFileBytes(file: SkillBundleFileV2): Uint8Array {
  return file.encoding === "base64" ? decodeBase64(file.content) : new TextEncoder().encode(file.content);
}

function canonicalBundlePath(path: string): string {
  return path.normalize("NFC");
}

function validateDecodedBundleFile(file: SkillBundleFileV2): number {
  const bytes = decodedFileBytes(file);
  const limit = file.path === "SKILL.md"
    ? MAX_SKILL_MARKDOWN_BYTES
    : file.media_type.startsWith("text/")
      ? MAX_SKILL_BUNDLE_TEXT_FILE_BYTES
      : MAX_SKILL_BUNDLE_ASSET_BYTES;
  if (bytes.byteLength > limit) throw new SkillBundleIngressError("Bundle file exceeds decoded byte limit");
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (isSecretBearingString(text)) throw new SkillBundleIngressError("Secret-bearing decoded bundle content");
  } catch (error) {
    if (error instanceof SkillBundleIngressError) throw error;
    if (file.media_type.startsWith("text/")) throw new SkillBundleIngressError("Text bundle content must be UTF-8");
  }
  return bytes.byteLength;
}

const nameSchema = z.string().min(1).max(128).regex(/^[a-z][a-z0-9.-]*$/u);
const skillIdSchema = z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/u);
const pathSchema = z.string().min(1).max(1_024).superRefine((path, context) => {
  if (path.includes("\\") || path.startsWith("/") || path.startsWith("//") || /^[a-z]:/iu.test(path)) {
    context.addIssue({ code: "custom", message: "Bundle path must be normalized and relative" });
    return;
  }
  const segments = path.split("/");
  if (segments.length > MAX_SKILL_BUNDLE_PATH_SEGMENTS || segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    context.addIssue({ code: "custom", message: "Bundle path is unsafe" });
  }
});
const workspacePrefixSchema = z.string().min(1).max(1_024).superRefine((prefix, context) => {
  const normalized = prefix.endsWith("/") ? prefix.slice(0, -1) : prefix;
  const parsed = pathSchema.safeParse(normalized);
  if (!parsed.success) context.addIssue({ code: "custom", message: "Workspace prefix is unsafe" });
});
const mediaTypeSchema = z.string().min(1).max(128).regex(/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/iu);
const digestSchema = z.string().regex(/^[a-f0-9]{64}$/u);
const descriptionSchema = z.string().min(1).max(MAX_SKILL_MARKDOWN_BYTES);
const encodedContentSchema = z.string().superRefine((value, context) => {
  if (serializedBytes(value) > MAX_SKILL_BUNDLE_BYTES * 2) {
    context.addIssue({ code: "custom", message: "Bundle file source is too large" });
  }
});

const bundleFileSchema = z.object({
  content: encodedContentSchema,
  encoding: z.enum(["base64", "utf8"]),
  media_type: mediaTypeSchema,
  path: pathSchema,
}).strict();

const executionSchema = z.object({
  completion_artifact_kinds: z.array(nameSchema).min(1).max(32),
  max_retries: z.number().int().min(0).max(8),
  max_turns: z.number().int().min(1).max(32),
  worker_role: nameSchema,
}).strict().superRefine((execution, context) => {
  if (new Set(execution.completion_artifact_kinds).size !== execution.completion_artifact_kinds.length) {
    context.addIssue({ code: "custom", message: "Duplicate completion artifact kinds" });
  }
});

const uniqueStrings = <T extends string>(message: string) => (values: readonly T[], context: z.RefinementCtx) => {
  if (new Set(values).size !== values.length) context.addIssue({ code: "custom", message });
};

const manifestSchema = z.object({
  planning: z.object({
    approval_policy: z.literal("explicit-before-start").optional(),
    allowed_tools: z.array(toolReferenceSchema).max(64),
    input_schema: portableJsonSchemaSchema,
    input_schema_id: z.string().min(1).max(256).optional(),
    output_schema: portableJsonSchemaSchema,
    output_schema_id: z.string().min(1).max(256).optional(),
    pipeline: pipelineReferenceSchema.optional(),
    plan_template: z.string().min(1).max(65536).optional(),
    retrieval_scopes: z.array(z.string().min(1).max(128)).max(32).optional(),
  }).strict().optional(),
  capabilities: z.array(nameSchema).min(1).max(64).superRefine(uniqueStrings("Duplicate capabilities")),
  dependencies: z.object({
    commands: z.array(toolReferenceSchema).max(64),
    skills: z.array(toolReferenceSchema).max(64),
  }).strict(),
  description: descriptionSchema,
  effect_requirements: z.object({
    schema_version: z.literal(1),
    workspace: z.object({ read_operations: z.array(workspaceOperationSchema).max(13), write_operations: z.array(workspaceOperationSchema).max(9), write_scope: z.literal("trial-output").optional() }).strict().optional(),
    research: z.object({ network: z.object({ kind: z.literal("public_only") }).strict(), actions: z.array(creationResearchActionSchema).min(1).max(creationResearchActionSchema.options.length) }).strict().optional(),
    media: z.object({ commands: z.array(toolReferenceSchema).min(1).max(2) }).strict().optional(),
  }).strict().optional(),
  execution: executionSchema,
  id: skillIdSchema,
  permissions: z.object({
    browser: z.boolean(),
    credential_slots: z.array(nameSchema).max(32).superRefine(uniqueStrings("Duplicate credential slots")),
    network_hosts: z.array(z.string().min(1).max(253).regex(/^[a-z0-9.-]+$/iu)).max(64).superRefine(uniqueStrings("Duplicate network hosts")),
    scripts: z.boolean(),
    workspace_prefixes: z.array(workspacePrefixSchema).max(64).superRefine(uniqueStrings("Duplicate workspace prefixes")),
  }).strict(),
  schema_version: z.literal(2),
  version: contractVersionSchema,
}).strict().superRefine((manifest, context) => {
  for (const field of ["commands", "skills"] as const) {
    const values = manifest.dependencies[field];
    const identities = values.map((value) => `${value.id}@${value.version}`);
    if (new Set(identities).size !== identities.length) {
      context.addIssue({ code: "custom", message: `Duplicate ${field} dependency`, path: ["dependencies", field] });
    }
  }
});

const sourceSchema = z.object({
  files: z.array(bundleFileSchema).min(1).max(MAX_SKILL_BUNDLE_FILES),
  manifest: manifestSchema,
  schema_version: z.literal(2),
}).strict().superRefine((source, context) => {
  let total = 0;
  for (const [index, file] of source.files.entries()) {
    try {
      total += validateDecodedBundleFile(file);
    } catch {
      context.addIssue({ code: "custom", message: "Invalid bounded bundle file", path: ["files", index] });
    }
  }
  if (total > MAX_SKILL_BUNDLE_BYTES) context.addIssue({ code: "custom", message: "Bundle exceeds decoded byte limit", path: ["files"] });
  const paths = source.files.map((file) => canonicalBundlePath(file.path));
  if (new Set(paths).size !== paths.length) context.addIssue({ code: "custom", message: "Duplicate bundle file path", path: ["files"] });
});

const compiledSchema = z.object({
  bundle_digest: digestSchema,
  files: z.array(bundleFileSchema.extend({ digest: digestSchema, size_bytes: z.number().int().min(0).max(MAX_SKILL_BUNDLE_ASSET_BYTES) }))
    .min(1)
    .max(MAX_SKILL_BUNDLE_FILES),
  manifest: manifestSchema,
  schema_version: z.literal(2),
}).strict().superRefine((bundle, context) => {
  let total = 0;
  for (const [index, file] of bundle.files.entries()) {
    try {
      const decodedBytes = validateDecodedBundleFile(file);
      if (file.size_bytes !== decodedBytes) {
        context.addIssue({ code: "custom", message: "Compiled file size does not match decoded bytes", path: ["files", index, "size_bytes"] });
      }
      total += decodedBytes;
    } catch {
      context.addIssue({ code: "custom", message: "Invalid bounded bundle file", path: ["files", index] });
    }
  }
  const paths = bundle.files.map((file) => canonicalBundlePath(file.path));
  if (new Set(paths).size !== paths.length) context.addIssue({ code: "custom", message: "Duplicate bundle file path", path: ["files"] });
  if (total > MAX_SKILL_BUNDLE_BYTES) context.addIssue({ code: "custom", message: "Bundle exceeds byte limit" });
});

function frozenSchema<T>(schema: z.ZodType<T>): z.ZodType<T> {
  return z.unknown().transform((value, context) => {
    try {
      return ownedSnapshot(value);
    } catch {
      context.addIssue({ code: "custom", message: "Invalid Skill Bundle" });
      return z.NEVER;
    }
  }).transform((value, context) => {
    const parsed = schema.safeParse(value);
    if (!parsed.success) {
      context.addIssue({ code: "custom", message: "Invalid Skill Bundle" });
      return z.NEVER;
    }
    return parsed.data;
  }).transform((value) => deepFreeze(value)) as z.ZodType<T>;
}

export const skillBundleSourceV2Schema: z.ZodType<SkillBundleSourceV2> = frozenSchema(sourceSchema) as unknown as z.ZodType<SkillBundleSourceV2>;
export const compiledSkillBundleV2Schema: z.ZodType<CompiledSkillBundleV2> = frozenSchema(compiledSchema) as unknown as z.ZodType<CompiledSkillBundleV2>;
/** Structural tool documentation; accepting bundle data still requires the owned ingress below. */
export const skillBundleManifestV2ContractSchema = manifestSchema;
export const skillBundleManifestV2Schema: z.ZodType<SkillBundleManifestV2> = frozenSchema(manifestSchema) as unknown as z.ZodType<SkillBundleManifestV2>;
export const skillBundlePathV2Schema = pathSchema;
