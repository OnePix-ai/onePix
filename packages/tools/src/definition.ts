import type {
  AgentTraceEventV1,
  BudgetConsumption,
} from "@onepix/agent-contracts";
import { portableJsonSchemaSchema } from "@onepix/agent-contracts";
import type { ArtifactRecord, ContractVersion, RelativeArtifactPath, TaskId } from "@onepix/domain";
import { relativeArtifactPathSchema, toolReferenceSchema } from "@onepix/domain";
import { z, type ZodType } from "zod";

export const toolSideEffectSchema = z.enum(["none", "local-write", "external-cost"]);
export const toolApprovalSchema = z.enum(["never", "conditional", "always"]);
export const toolIdempotencySchema = z.enum(["safe", "keyed", "unsafe"]);

export interface ToolBudgetAccount {
  readonly account_id: string;
}

export interface ToolBudgetConsumer {
  consume(
    consumption: BudgetConsumption,
    context: {
      readonly account: ToolBudgetAccount;
      readonly idempotency_key?: string;
      readonly pipeline_task_id: TaskId;
      readonly tool: { readonly id: string; readonly version: ContractVersion };
    },
  ): Promise<void>;
}

/**
 * An admitted emit must settle and must not continue effects after its returned
 * promise settles. Context emits are drained before executor settlement; Utility
 * Process supervision owns forced termination of a non-cooperative sink.
 */
export interface ToolTraceSink {
  emit(event: AgentTraceEventV1): Promise<void>;
}

export interface ToolTraceEmitter {
  emit(argumentsValue: Readonly<Record<string, unknown>>): Promise<void>;
}

export interface ToolCancellationToken {
  readonly aborted: boolean;
  readonly throwIfAborted: () => void;
}

/**
 * Admitted writes must settle when `signal` aborts and must not continue effects
 * after settlement. The executor awaits them; Utility Process supervision owns
 * forced termination of a non-cooperative implementation.
 */
export interface ToolApplicationArtifactWriterPort {
  write(path: RelativeArtifactPath, signal: AbortSignal): Promise<void>;
}

export interface ToolApplicationUseCases {
  readonly artifactWriter?: ToolApplicationArtifactWriterPort;
}

export interface ToolArtifactWriterCapability {
  write(path: RelativeArtifactPath, cancellation: ToolCancellationToken): Promise<void>;
}

export interface ToolCapabilities {
  readonly artifactWriter?: ToolArtifactWriterCapability;
}

export interface ToolContext {
  readonly artifactReferences: readonly ArtifactRecord[];
  readonly budget: ToolBudgetAccount;
  readonly cancellation: ToolCancellationToken;
  readonly pipelineTaskId: TaskId;
  readonly trace: ToolTraceEmitter;
  readonly useCases: ToolCapabilities;
}

export interface ToolDefinition<I, O> {
  readonly id: string;
  readonly version: ContractVersion;
  readonly inputSchema: ZodType<I>;
  readonly outputSchema: ZodType<O>;
  readonly sideEffect: "none" | "local-write" | "external-cost";
  readonly approval: "never" | "conditional" | "always";
  readonly idempotency: "safe" | "keyed" | "unsafe";
  execute(input: I, context: ToolContext): Promise<O>;
}

export type AnyToolDefinition = ToolDefinition<unknown, unknown>;

export interface ToolSchema<T> {
  readonly parse: (value: unknown) => T;
}

export interface RegisteredToolDefinition<I, O> {
  readonly id: string;
  readonly version: ContractVersion;
  readonly inputSchema: ToolSchema<I>;
  readonly outputSchema: ToolSchema<O>;
  readonly sideEffect: "none" | "local-write" | "external-cost";
  readonly approval: "never" | "conditional" | "always";
  readonly idempotency: "safe" | "keyed" | "unsafe";
  readonly execute: (input: I, context: ToolContext) => Promise<O>;
}

export type AnyRegisteredToolDefinition = RegisteredToolDefinition<unknown, unknown>;

const approvalForSideEffect = {
  "external-cost": "always",
  "local-write": "conditional",
  none: "never",
} as const;

const toolDefinitionFields = [
  "approval",
  "execute",
  "id",
  "idempotency",
  "inputSchema",
  "outputSchema",
  "sideEffect",
  "version",
] as const;

type ToolDefinitionField = (typeof toolDefinitionFields)[number];
type CapturedToolDefinition = Record<ToolDefinitionField, unknown>;

function stableConstructionError(message: string): Error {
  return new Error(message);
}

function readOwnDataProperty(value: object, key: PropertyKey, label: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (descriptor === undefined || !("value" in descriptor)) {
    throw stableConstructionError(`${label} must be an own data property`);
  }
  return descriptor.value;
}

function assertClosedOwnKeys(value: object, allowed: readonly string[], label: string): void {
  const allowedKeys = new Set(allowed);
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string" || !allowedKeys.has(key)) {
      throw stableConstructionError(`${label} contains an unknown capability`);
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || !("value" in descriptor)) {
      throw stableConstructionError(`${label}.${key} must be an own data property`);
    }
  }
}

function captureToolDefinition(definition: unknown): CapturedToolDefinition {
  if (definition === null || Array.isArray(definition) || typeof definition !== "object") {
    throw stableConstructionError("Invalid Tool definition");
  }
  const allowed = new Set<string>(toolDefinitionFields);
  const captured = new Map<ToolDefinitionField, unknown>();
  for (const key of Reflect.ownKeys(definition)) {
    if (typeof key !== "string" || !allowed.has(key)) {
      throw stableConstructionError("Invalid Tool definition");
    }
    const descriptor = Object.getOwnPropertyDescriptor(definition, key);
    if (descriptor === undefined || !("value" in descriptor)) {
      throw stableConstructionError("Invalid Tool definition");
    }
    captured.set(key as ToolDefinitionField, descriptor.value);
  }
  for (const field of toolDefinitionFields) {
    if (!captured.has(field)) {
      throw stableConstructionError("Invalid Tool definition");
    }
  }
  return Object.fromEntries(captured) as CapturedToolDefinition;
}

function assertNoStatefulSchemaSemantics(schema: ZodType): void {
  const visited = new Set<object>();
  const visit = (node: ZodType): void => {
    if (visited.has(node)) {
      return;
    }
    visited.add(node);
    const internals = (node as unknown as {
      readonly _zod: {
        readonly def: Record<string, unknown>;
        readonly toJSONSchema?: unknown;
      };
    })._zod;
    if (typeof internals.toJSONSchema === "function") {
      throw stableConstructionError("Unsupported Tool schema semantics");
    }
    const definition = internals.def;
    if (["catch", "custom", "lazy", "pipe", "readonly", "transform"].includes(String(definition.type))) {
      throw stableConstructionError("Unsupported Tool schema semantics");
    }
    if (definition.coerce === true) {
      throw stableConstructionError("Unsupported Tool schema semantics");
    }
    if (
      definition.type === "object" &&
      (!(definition.catchall instanceof z.ZodType) ||
        (definition.catchall as unknown as { readonly _zod: { readonly def: { readonly type: unknown } } })._zod.def.type !== "never")
    ) {
      throw stableConstructionError("Unsupported Tool schema semantics");
    }
    if (Array.isArray(definition.checks)) {
      for (const check of definition.checks) {
        if (check === null || typeof check !== "object") {
          throw stableConstructionError("Unsupported Tool schema semantics");
        }
        const checkDefinition = (check as { readonly _zod?: { readonly def?: { readonly check?: unknown } } })._zod?.def;
        if (checkDefinition?.check === "custom" || checkDefinition?.check === "overwrite") {
          throw stableConstructionError("Unsupported Tool schema semantics");
        }
        const detailedCheck = (check as {
          readonly _zod?: {
            readonly def?: {
              readonly check?: unknown;
              readonly format?: unknown;
              readonly pattern?: unknown;
            };
          };
        })._zod?.def;
        if (
          detailedCheck?.check === "string_format" &&
          detailedCheck.format === "regex" &&
          detailedCheck.pattern instanceof RegExp &&
          detailedCheck.pattern.flags !== "" &&
          detailedCheck.pattern.flags !== "u"
        ) {
          throw stableConstructionError("Unsupported Tool schema semantics");
        }
      }
    }

    for (const [key, value] of Object.entries(definition)) {
      if (value instanceof z.ZodType) {
        visit(value);
        continue;
      }
      if (Array.isArray(value)) {
        for (const item of value) {
          if (item instanceof z.ZodType) {
            visit(item);
          }
        }
        continue;
      }
      if (key === "shape" && value !== null && typeof value === "object") {
        for (const child of Object.values(value)) {
          if (child instanceof z.ZodType) {
            visit(child);
          }
        }
      }
    }
  };
  visit(schema);
}

function ownedSchemaAdapter<T>(schema: unknown): ToolSchema<T> {
  if (!(schema instanceof z.ZodType)) {
    throw stableConstructionError("Invalid Tool definition");
  }
  assertNoStatefulSchemaSemantics(schema);
  const exported = z.toJSONSchema(schema, {
    cycles: "throw",
    io: "input",
    reused: "inline",
    unrepresentable: "throw",
  });
  const portable = portableJsonSchemaSchema.parse(structuredClone(exported));
  const privateParser = z.fromJSONSchema(portable);
  return Object.freeze({
    parse(value: unknown): T {
      return privateParser.parse(value) as T;
    },
  });
}

function assertToolPolicyCombinationInternal(definition: {
  readonly approval: unknown;
  readonly sideEffect: unknown;
}): void {
  const sideEffect = toolSideEffectSchema.parse(definition.sideEffect);
  const approval = toolApprovalSchema.parse(definition.approval);
  if (approvalForSideEffect[sideEffect] !== approval) {
    throw stableConstructionError("Invalid Tool policy");
  }
}

export function toolKey(tool: { readonly id: string; readonly version: ContractVersion }): string {
  try {
    return `${tool.id}@${tool.version}`;
  } catch {
    throw stableConstructionError("Invalid Tool reference");
  }
}

export function assertToolPolicyCombination(definition: {
  readonly approval: unknown;
  readonly sideEffect: unknown;
}): void {
  try {
    assertToolPolicyCombinationInternal(definition);
  } catch {
    throw stableConstructionError("Invalid Tool policy");
  }
}

export function createToolApplicationUseCases(value: unknown = {}): ToolApplicationUseCases {
  try {
    if (value === null || Array.isArray(value) || typeof value !== "object") {
      throw stableConstructionError("Invalid Tool use-case capabilities");
    }
    assertClosedOwnKeys(value, ["artifactWriter"], "Tool use-case capabilities");
    if (!Object.hasOwn(value, "artifactWriter")) {
      return Object.freeze({});
    }

    const artifactWriter = readOwnDataProperty(value, "artifactWriter", "Tool use-case capabilities.artifactWriter");
    if (artifactWriter === null || Array.isArray(artifactWriter) || typeof artifactWriter !== "object") {
      throw stableConstructionError("Invalid Tool artifactWriter capability");
    }
    assertClosedOwnKeys(artifactWriter, ["write"], "Tool artifactWriter capability");
    if (!Object.hasOwn(artifactWriter, "write")) {
      throw stableConstructionError("Invalid Tool artifactWriter capability");
    }
    const write = readOwnDataProperty(artifactWriter, "write", "Tool artifactWriter capability.write");
    if (typeof write !== "function") {
      throw stableConstructionError("Invalid Tool artifactWriter capability");
    }

    const ownedWriter: ToolApplicationArtifactWriterPort = Object.freeze({
      async write(path: RelativeArtifactPath, signal: AbortSignal): Promise<void> {
        const parsedPath = relativeArtifactPathSchema.parse(path);
        await Reflect.apply(write, undefined, [parsedPath, signal]);
      },
    });
    return Object.freeze({ artifactWriter: ownedWriter });
  } catch {
    throw stableConstructionError("Invalid Tool use-case capabilities");
  }
}

export function createToolBudgetAccount(value: unknown): ToolBudgetAccount {
  try {
    if (value === null || Array.isArray(value) || typeof value !== "object") {
      throw stableConstructionError("Invalid Tool budget account");
    }
    assertClosedOwnKeys(value, ["account_id"], "Tool budget account");
    const accountId = readOwnDataProperty(value, "account_id", "Tool budget account.account_id");
    const parsedAccountId = z
      .string()
      .min(1)
      .max(128)
      .regex(/^[a-z][a-z0-9._-]{0,127}$/u)
      .parse(accountId);
    return Object.freeze({ account_id: parsedAccountId });
  } catch {
    throw stableConstructionError("Invalid Tool budget account");
  }
}

export function validateToolDefinition<I, O>(definition: ToolDefinition<I, O>): RegisteredToolDefinition<I, O> {
  try {
    const captured = captureToolDefinition(definition);
    const reference = toolReferenceSchema.parse({ id: captured.id, version: captured.version });
    const sideEffect = toolSideEffectSchema.parse(captured.sideEffect);
    const approval = toolApprovalSchema.parse(captured.approval);
    const idempotency = toolIdempotencySchema.parse(captured.idempotency);
    assertToolPolicyCombinationInternal({ approval, sideEffect });
    const inputSchema = ownedSchemaAdapter<I>(captured.inputSchema);
    const outputSchema = ownedSchemaAdapter<O>(captured.outputSchema);
    if (typeof captured.execute !== "function") {
      throw stableConstructionError("Invalid Tool definition");
    }
    const execute = captured.execute;
    return Object.freeze({
      approval,
      async execute(input: I, context: ToolContext): Promise<O> {
        return await Reflect.apply(execute, undefined, [input, context]) as O;
      },
      id: reference.id,
      idempotency,
      inputSchema,
      outputSchema,
      sideEffect,
      version: reference.version,
    });
  } catch {
    throw stableConstructionError("Invalid Tool definition");
  }
}
