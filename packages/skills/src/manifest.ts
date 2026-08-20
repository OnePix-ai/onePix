import {
  isSecretBearingKey,
  isSecretBearingString,
  portableJsonSchemaSchema,
  type PortableJsonSchema,
} from "@onepix/agent-contracts";
import {
  contractVersionSchema,
  pipelineReferenceSchema,
  toolReferenceSchema,
  type ContractVersion,
} from "@onepix/domain";
import { z } from "zod";

export const MAX_SKILL_MANIFEST_BYTES = 256 * 1_024;
export const MAX_SKILL_TEXT_BYTES = 64 * 1_024;
export const MAX_SKILL_TOOLS = 64;
export const MAX_SKILL_RETRIEVAL_SCOPES = 32;
export const MAX_SKILL_RETRIEVAL_SCOPE_BYTES = 128;

const MAX_RAW_ARRAY_ITEMS = 8_192;
const MAX_RAW_DEPTH = 192;
const MAX_RAW_NODES = 32_768;
const MAX_RAW_OBJECT_KEYS = 1_024;

type JsonPrimitive = boolean | null | number | string;
type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };

export interface SkillToolReference {
  readonly id: string;
  readonly version: ContractVersion;
}

export interface SkillExecutionPolicyV1 {
  readonly allowed_commands: readonly SkillToolReference[];
  readonly completion_artifact_kinds: readonly string[];
  readonly max_retries: number;
  readonly max_turns: number;
  readonly worker_role: string;
}

export interface SkillManifestV1 {
  readonly approval_policy?: "explicit-before-start";
  readonly allowed_tools: readonly SkillToolReference[];
  readonly execution?: SkillExecutionPolicyV1;
  readonly id: string;
  readonly input_schema: PortableJsonSchema;
  readonly input_schema_id?: string;
  readonly instructions: string;
  readonly output_schema: PortableJsonSchema;
  readonly output_schema_id?: string;
  readonly pipeline?: z.output<typeof pipelineReferenceSchema>;
  readonly plan_template?: string;
  readonly retrieval_scopes?: readonly string[];
  readonly schema_version: 1;
  readonly version: ContractVersion;
}

class SkillIngressError extends Error {}

function serializedBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}

function assertSecretSafeJson(value: JsonValue): void {
  if (typeof value === "string") {
    if (isSecretBearingString(value)) {
      throw new SkillIngressError("Skill manifest contains secret-bearing text");
    }
    return;
  }
  if (value === null || typeof value !== "object") {
    return;
  }
  if (Array.isArray(value)) {
    for (const nested of value) {
      assertSecretSafeJson(nested);
    }
    return;
  }
  for (const key of Object.keys(value)) {
    if (isSecretBearingKey(key)) {
      throw new SkillIngressError("Skill manifest contains a secret-bearing key");
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || !("value" in descriptor)) {
      throw new SkillIngressError("Skill manifest snapshot is invalid");
    }
    assertSecretSafeJson(descriptor.value);
  }
}

function isArrayIndexKey(key: string): boolean {
  if (!/^(?:0|[1-9][0-9]*)$/u.test(key)) {
    return false;
  }
  const index = Number(key);
  return Number.isSafeInteger(index) && index >= 0 && index <= 4_294_967_294;
}

function snapshotJsonValue(
  value: unknown,
  path: readonly (string | number)[],
  stack: WeakSet<object>,
  state: { nodes: number },
  depth: number,
): JsonValue {
  state.nodes += 1;
  if (state.nodes > MAX_RAW_NODES) {
    throw new SkillIngressError("Skill manifest exceeds node limit");
  }
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new SkillIngressError("Skill manifest numbers must be finite");
    }
    return value;
  }
  if (value === undefined || typeof value === "bigint" || typeof value === "function" || typeof value === "symbol") {
    throw new SkillIngressError("Skill manifest contains a non-JSON value");
  }
  if (typeof value !== "object") {
    throw new SkillIngressError("Skill manifest contains a non-JSON value");
  }
  if (depth > MAX_RAW_DEPTH) {
    throw new SkillIngressError("Skill manifest exceeds depth limit");
  }
  if (stack.has(value)) {
    throw new SkillIngressError("Skill manifest contains a cycle");
  }
  stack.add(value);

  try {
    if (Array.isArray(value)) {
      if (Object.getPrototypeOf(value) !== Array.prototype) {
        throw new SkillIngressError("Skill manifest arrays must use the standard prototype");
      }
      const lengthDescriptor = Object.getOwnPropertyDescriptor(value, "length");
      if (
        lengthDescriptor === undefined ||
        lengthDescriptor.enumerable ||
        !("value" in lengthDescriptor) ||
        !Number.isInteger(lengthDescriptor.value) ||
        lengthDescriptor.value < 0 ||
        lengthDescriptor.value > MAX_RAW_ARRAY_ITEMS
      ) {
        throw new SkillIngressError("Skill manifest array length is invalid");
      }
      const length = lengthDescriptor.value as number;
      for (const key of Reflect.ownKeys(value)) {
        if (typeof key !== "string" || (key !== "length" && !isArrayIndexKey(key))) {
          throw new SkillIngressError("Skill manifest arrays cannot have extra properties");
        }
        if (key !== "length" && Number(key) >= length) {
          throw new SkillIngressError("Skill manifest array index is out of range");
        }
      }
      const output: JsonValue[] = [];
      for (let index = 0; index < length; index += 1) {
        const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
        if (descriptor === undefined || !descriptor.enumerable || !("value" in descriptor)) {
          throw new SkillIngressError("Skill manifest arrays must be dense data properties");
        }
        output.push(snapshotJsonValue(descriptor.value, [...path, index], stack, state, depth + 1));
      }
      return output;
    }

    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new SkillIngressError("Skill manifest objects must be plain");
    }
    const ownKeys = Reflect.ownKeys(value);
    if (ownKeys.length > MAX_RAW_OBJECT_KEYS) {
      throw new SkillIngressError("Skill manifest object exceeds key limit");
    }
    if (ownKeys.some((key) => typeof key !== "string")) {
      throw new SkillIngressError("Skill manifest symbol keys are not allowed");
    }
    const output = Object.create(null) as { [key: string]: JsonValue };
    for (const key of (ownKeys as string[]).sort()) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (descriptor === undefined || !descriptor.enumerable || !("value" in descriptor)) {
        throw new SkillIngressError("Skill manifest properties must be enumerable data properties");
      }
      Object.defineProperty(output, key, {
        configurable: true,
        enumerable: true,
        value: snapshotJsonValue(descriptor.value, [...path, key], stack, state, depth + 1),
        writable: true,
      });
    }
    return output;
  } finally {
    stack.delete(value);
  }
}

function ownedManifestSnapshot(value: unknown): JsonValue {
  const snapshot = snapshotJsonValue(value, [], new WeakSet(), { nodes: 0 }, 0);
  if (serializedBytes(snapshot) > MAX_SKILL_MANIFEST_BYTES) {
    throw new SkillIngressError("Skill manifest exceeds serialized byte limit");
  }
  assertSecretSafeJson(snapshot);
  return snapshot;
}

function boundedText(maxBytes: number, allowEmpty: boolean): z.ZodType<string> {
  return z.string().superRefine((value, context) => {
    if (!allowEmpty && value.length === 0) {
      context.addIssue({ code: "custom", message: "Skill text cannot be empty" });
    }
    if (serializedBytes(value) > maxBytes) {
      context.addIssue({ code: "custom", message: "Skill text exceeds serialized byte limit" });
    }
  });
}

const skillIdSchema = z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/u);
const instructionSchema = boundedText(MAX_SKILL_TEXT_BYTES, false);
const planTemplateSchema = boundedText(MAX_SKILL_TEXT_BYTES, true);
const retrievalScopeSchema = boundedText(MAX_SKILL_RETRIEVAL_SCOPE_BYTES, false);
const schemaIdSchema = z.string().regex(/^[a-z][a-z0-9.-]{0,127}$/u);
const executionNameSchema = z.string().min(1).max(128).regex(/^[a-z][a-z0-9.-]*$/u);

const skillExecutionPolicySchema = z.object({
  allowed_commands: z.array(toolReferenceSchema).min(1).max(MAX_SKILL_TOOLS),
  completion_artifact_kinds: z.array(executionNameSchema).min(1).max(32),
  max_retries: z.number().int().min(0).max(8),
  max_turns: z.number().int().min(1).max(32),
  worker_role: executionNameSchema,
}).strict().superRefine((execution, context) => {
  const commandKeys = execution.allowed_commands.map((command) => `${command.id}@${command.version}`);
  if (new Set(commandKeys).size !== commandKeys.length) {
    context.addIssue({ code: "custom", message: "Skill execution policy contains duplicate commands" });
  }
  if (new Set(execution.completion_artifact_kinds).size !== execution.completion_artifact_kinds.length) {
    context.addIssue({ code: "custom", message: "Skill execution policy contains duplicate artifact kinds" });
  }
});

const parsedSkillManifestSchema = z
  .object({
    approval_policy: z.literal("explicit-before-start").optional(),
    allowed_tools: z.array(toolReferenceSchema).max(MAX_SKILL_TOOLS),
    execution: skillExecutionPolicySchema.optional(),
    id: skillIdSchema,
    input_schema: portableJsonSchemaSchema,
    input_schema_id: schemaIdSchema.optional(),
    instructions: instructionSchema,
    output_schema: portableJsonSchemaSchema,
    output_schema_id: schemaIdSchema.optional(),
    pipeline: pipelineReferenceSchema.optional(),
    plan_template: planTemplateSchema.optional(),
    retrieval_scopes: z.array(retrievalScopeSchema).max(MAX_SKILL_RETRIEVAL_SCOPES).optional(),
    schema_version: z.literal(1),
    version: contractVersionSchema,
  })
  .strict()
  .superRefine((manifest, context) => {
    const toolKeys = new Set<string>();
    for (const [index, tool] of manifest.allowed_tools.entries()) {
      const key = `${tool.id}@${tool.version}`;
      if (toolKeys.has(key)) {
        context.addIssue({
          code: "custom",
          message: "Skill manifest contains duplicate Tool references",
          path: ["allowed_tools", index],
        });
      }
      toolKeys.add(key);
    }
    if (
      manifest.retrieval_scopes !== undefined &&
      new Set(manifest.retrieval_scopes).size !== manifest.retrieval_scopes.length
    ) {
      context.addIssue({
        code: "custom",
        message: "Skill manifest contains duplicate retrieval scopes",
        path: ["retrieval_scopes"],
      });
    }
  });

function deepFreeze<T>(value: T, visited = new WeakSet<object>()): T {
  if (value === null || typeof value !== "object" || visited.has(value)) {
    return value;
  }
  visited.add(value);
  for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(value))) {
    if ("value" in descriptor) {
      deepFreeze(descriptor.value, visited);
    }
  }
  return Object.freeze(value);
}

export const skillManifestSchema: z.ZodType<SkillManifestV1> = z
  .unknown()
  .transform((value, context) => {
    try {
      return ownedManifestSnapshot(value);
    } catch {
      context.addIssue({ code: "custom", message: "Invalid Skill manifest" });
      return z.NEVER;
    }
  })
  .transform((value, context) => {
    const parsed = parsedSkillManifestSchema.safeParse(value);
    if (!parsed.success) {
      context.addIssue({ code: "custom", message: "Invalid Skill manifest" });
      return z.NEVER;
    }
    return parsed.data;
  })
  .transform((value) => deepFreeze(value)) as z.ZodType<SkillManifestV1>;

export function skillKey(skill: { readonly id: string; readonly version: ContractVersion }): string {
  return `${skill.id}@${skill.version}`;
}
