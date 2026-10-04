import {
  preflightSafeJsonValue,
  type JsonPreflightOptions,
  type JsonValue,
} from "@onepix/agent-contracts";
import type { OnePixErrorRecord, TaskId } from "@onepix/domain";
import {
  onePixErrorRecordSchema,
  taskIdSchema,
} from "@onepix/domain";
import { z } from "zod";

export const MAX_MEMORY_ENTRY_BYTES = 65_536;
export const MAX_MEMORY_QUERY_LIMIT = 64;
export const MAX_MEMORY_QUERY_SCOPES = 32;

const opaqueScopeIdPattern = /^[a-z][a-z0-9._-]{0,127}$/u;
const globalIdPattern = /^[a-z][a-z0-9._-]{0,127}$/u;
const sha256Pattern = /^[a-f0-9]{64}$/u;

const entrySafetyOptions: JsonPreflightOptions = {
  maxArrayItems: 4_096,
  maxDepth: 64,
  maxNodes: 16_384,
  maxObjectKeys: 512,
  maxSerializedBytes: MAX_MEMORY_ENTRY_BYTES,
  maxStringBytes: MAX_MEMORY_ENTRY_BYTES,
};

const querySafetyOptions: JsonPreflightOptions = {
  maxArrayItems: MAX_MEMORY_QUERY_SCOPES,
  maxDepth: 8,
  maxNodes: 128,
  maxObjectKeys: 8,
  maxSerializedBytes: 16_384,
  maxStringBytes: 1_024,
};

const scalarSafetyOptions: JsonPreflightOptions = {
  maxArrayItems: 0,
  maxDepth: 1,
  maxNodes: 2,
  maxObjectKeys: 0,
  maxSerializedBytes: 512,
  maxStringBytes: 256,
};

const memoryInputError = Object.freeze(onePixErrorRecordSchema.parse({
  code: "INPUT_INVALID",
  message: "Invalid memory input",
  retryable: false,
}));

export type OpaqueScopeId = string;
export type MemoryEntryId = string;
export type MemoryScopeV1 =
  | `run:${TaskId}`
  | `project:${OpaqueScopeId}`
  | `user:${OpaqueScopeId}`
  | `episodic:${OpaqueScopeId}`
  | `artifact:${string}`;

export interface MemoryEntryV1 {
  readonly id: MemoryEntryId;
  readonly schema_version: 1;
  readonly scope: MemoryScopeV1;
  readonly value: JsonValue;
}

export interface MemoryQueryV1 {
  readonly limit: number;
  readonly scopes: readonly MemoryScopeV1[];
}

export interface MemoryStore {
  put(entry: MemoryEntryV1): Promise<void>;
  get(id: string): Promise<MemoryEntryV1 | undefined>;
  list(query: MemoryQueryV1): Promise<readonly MemoryEntryV1[]>;
  delete(id: string): Promise<boolean>;
  clearScope(scope: MemoryScopeV1): Promise<number>;
}

const memoryIdSchema = z.string().regex(globalIdPattern);

export const memoryScopeSchema: z.ZodType<MemoryScopeV1> = z
  .string()
  .superRefine((value, context) => {
    const separator = value.indexOf(":");
    if (separator <= 0 || separator === value.length - 1) {
      context.addIssue({ code: "custom", message: "Invalid memory scope" });
      return;
    }
    const kind = value.slice(0, separator);
    const payload = value.slice(separator + 1);
    const valid = kind === "run"
      ? taskIdSchema.safeParse(payload).success
      : kind === "artifact"
        ? sha256Pattern.test(payload)
        : ["project", "user", "episodic"].includes(kind) && opaqueScopeIdPattern.test(payload);
    if (!valid) {
      context.addIssue({ code: "custom", message: "Invalid memory scope" });
    }
  }) as z.ZodType<MemoryScopeV1>;

const memoryEntrySchema = z
  .object({
    id: memoryIdSchema,
    schema_version: z.literal(1),
    scope: memoryScopeSchema,
    value: z.unknown(),
  })
  .strict() as z.ZodType<MemoryEntryV1>;

export const memoryQuerySchema: z.ZodType<MemoryQueryV1> = z
  .object({
    limit: z.number().int().min(1).max(MAX_MEMORY_QUERY_LIMIT),
    scopes: z.array(memoryScopeSchema).min(1).max(MAX_MEMORY_QUERY_SCOPES),
  })
  .strict()
  .superRefine((query, context) => {
    if (new Set(query.scopes).size !== query.scopes.length) {
      context.addIssue({ code: "custom", message: "Memory query scopes must be unique" });
    }
  }) as z.ZodType<MemoryQueryV1>;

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

function snapshotWithSchema<T>(
  value: unknown,
  schema: z.ZodType<T>,
  options: JsonPreflightOptions,
): T {
  const snapshot = preflightSafeJsonValue(value, options);
  if (!snapshot.ok) {
    throw memoryInputError;
  }
  const parsed = schema.safeParse(snapshot.value);
  if (!parsed.success) {
    throw memoryInputError;
  }
  return deepFreeze(parsed.data);
}

export function snapshotMemoryEntryInput(value: unknown): MemoryEntryV1 {
  return snapshotWithSchema(value, memoryEntrySchema, entrySafetyOptions);
}

export function snapshotMemoryQueryInput(value: unknown): MemoryQueryV1 {
  return snapshotWithSchema(value, memoryQuerySchema, querySafetyOptions);
}

export function snapshotMemoryIdInput(value: unknown): string {
  return snapshotWithSchema(value, memoryIdSchema, scalarSafetyOptions);
}

export function snapshotMemoryScopeInput(value: unknown): MemoryScopeV1 {
  return snapshotWithSchema(value, memoryScopeSchema, scalarSafetyOptions);
}

export function memoryBoundaryError(): OnePixErrorRecord {
  return memoryInputError;
}
