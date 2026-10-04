import {
  preflightSafeJsonValue,
  type JsonValue,
} from "@onepix/agent-contracts";
import {
  contractVersionSchema,
  isoDateTimeSchema,
} from "@onepix/domain";
import { z } from "zod";

import type { ToolContext, ToolDefinition } from "./definition.js";

const utf8Encoder = new TextEncoder();
const recordIdSchema = z.string().regex(/^[a-z][a-z0-9._-]{0,127}$/u);
const scopeInputSchema = z.string().regex(/^(?:global|project_[a-z0-9]{26})$/u);

export const libraryReadToolInputSchema = z.strictObject({
  kind: z.enum(["knowledge", "memory", "skill"]),
  limit: z.int().positive().max(100),
  scope: scopeInputSchema,
});

const draftRecordInputSchema = z.strictObject({
  collection_id: recordIdSchema.optional(),
  content: z.string().max(262_144).optional(),
  description: z.string().max(1_024).optional(),
  display_name: z.string().max(192).optional(),
  kind: z.enum(["knowledge-collection", "knowledge-document", "memory", "skill"]),
  manifest: z.unknown().optional(),
  name: z.string().max(128).optional(),
  scope: scopeInputSchema,
  version: contractVersionSchema.optional(),
});

export const libraryDraftUpsertToolInputSchema = z.strictObject({
  expected_revision: z.int().nonnegative().optional(),
  record: draftRecordInputSchema,
  record_id: recordIdSchema,
});

export const libraryChangeRequestToolInputSchema = z.strictObject({
  expected_revision: z.int().nonnegative(),
  operation: z.enum(["activate", "delete", "disable", "restore"]),
  record_id: recordIdSchema,
});

const recordSummarySchema = z.strictObject({
  id: recordIdSchema,
  kind: z.enum(["knowledge", "memory", "skill"]),
  revision: z.int().nonnegative(),
  status: z.enum(["active", "disabled", "draft", "invalid"]),
  updated_at: isoDateTimeSchema,
});

const readOutputSchema = z.strictObject({
  records: z.array(recordSummarySchema).max(100),
});

const mutationOutputSchema = z.strictObject({
  approval_id: recordIdSchema.optional(),
  deleted: z.literal(true).optional(),
  record_id: recordIdSchema.optional(),
  revision: z.int().nonnegative().optional(),
  status: z.enum(["applied", "approval_required", "conflict", "invalid"]),
});

export interface AgentLibraryRecordSummary {
  readonly id: string;
  readonly kind: "knowledge" | "memory" | "skill";
  readonly revision: number;
  readonly status: "active" | "disabled" | "draft" | "invalid";
  readonly updated_at: string;
}

export type AgentLibraryScope =
  | { readonly kind: "global" }
  | { readonly kind: "project"; readonly project_id: string };

export type AgentLibraryMutationInput =
  | {
      readonly expected_revision: number | null;
      readonly operation: "draft-upsert";
      readonly record: Readonly<Record<string, unknown>>;
      readonly record_id: string;
    }
  | {
      readonly expected_revision: number;
      readonly operation: "activate" | "delete" | "disable" | "restore";
      readonly record_id: string;
    };

export type AgentLibraryMutationOutput =
  | { readonly record_id: string; readonly revision: number; readonly status: "applied" }
  | { readonly deleted: true; readonly record_id: string; readonly status: "applied" }
  | { readonly approval_id: string; readonly status: "approval_required" }
  | { readonly record_id: string; readonly status: "conflict" | "invalid" };

export interface AgentLibraryManagementPort {
  list(input: {
    readonly kind: "knowledge" | "memory" | "skill";
    readonly limit: number;
    readonly scope: AgentLibraryScope;
  }): Promise<readonly AgentLibraryRecordSummary[]>;
  mutate(input: AgentLibraryMutationInput): Promise<AgentLibraryMutationOutput>;
}

type LibraryReadToolInput = z.infer<typeof libraryReadToolInputSchema>;
interface LibraryDraftUpsertToolInput {
  readonly expected_revision?: number;
  readonly record: z.infer<typeof draftRecordInputSchema>;
  readonly record_id: string;
}
type LibraryChangeRequestToolInput = z.infer<typeof libraryChangeRequestToolInputSchema>;
type LibraryReadToolOutput = z.infer<typeof readOutputSchema>;
type LibraryMutationToolOutput = z.infer<typeof mutationOutputSchema>;

const forbiddenAuthorityKeys = new Set([
  "actor",
  "approvalid",
  "argv",
  "code",
  "command",
  "credential",
  "entrypoint",
  "executable",
  "filepath",
  "namespace",
  "path",
  "process",
  "require",
  "root",
  "rootpath",
  "script",
  "shell",
  "storagenamespace",
]);

function normalizedKey(key: string): string {
  return key.toLowerCase().replaceAll(/[^a-z0-9]/gu, "");
}

function containsExecutableAuthority(value: JsonValue): boolean {
  if (typeof value === "string") {
    return /(?:\brequire\s*\(|\bimport\s*\(|\bnode:|\bchild_process\b|#!\s*\/|\bpowershell(?:\.exe)?\b)/u.test(value);
  }
  if (value === null || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some(containsExecutableAuthority);
  return Object.entries(value).some(([key, nested]) =>
    forbiddenAuthorityKeys.has(normalizedKey(key)) || containsExecutableAuthority(nested)
  );
}

function toolFailure() {
  return Object.freeze({
    code: "WORKFLOW_FAILED" as const,
    message: "Library Tool input is invalid",
    retryable: false,
  });
}

function assertBytes(value: string | undefined, maximum: number): void {
  if (value === undefined || utf8Encoder.encode(value).byteLength > maximum) {
    throw toolFailure();
  }
}

function ownedScope(value: z.infer<typeof scopeInputSchema>): AgentLibraryScope {
  if (value === "global") {
    return Object.freeze({ kind: "global" });
  }
  return Object.freeze({ kind: "project", project_id: value });
}

function assertExactKeys(
  value: Readonly<Record<string, unknown>>,
  expected: readonly string[],
): void {
  const actual = Object.keys(value).sort();
  const wanted = [...expected].sort();
  if (actual.length !== wanted.length || actual.some((key, index) => key !== wanted[index])) {
    throw toolFailure();
  }
}

function ownedDraftInput(input: LibraryDraftUpsertToolInput): AgentLibraryMutationInput {
  const preflight = preflightSafeJsonValue(input, {
    maxArrayItems: 8_192,
    maxDepth: 192,
    maxNodes: 32_768,
    maxObjectKeys: 1_024,
    maxSerializedBytes: 1_048_576,
    maxStringBytes: 786_432,
  });
  if (!preflight.ok || containsExecutableAuthority(preflight.value)) throw toolFailure();

  const parsed = libraryDraftUpsertToolInputSchema.safeParse(preflight.value);
  if (!parsed.success) throw toolFailure();
  const record = parsed.data.record;
  const scope = ownedScope(record.scope);
  let ownedRecord: Readonly<Record<string, unknown>>;

  if (record.kind === "memory") {
    assertExactKeys(record, ["content", "kind", "name", "scope"]);
    assertBytes(record.content, 32_768);
    assertBytes(record.name, 128);
    ownedRecord = Object.freeze({
      content: record.content,
      kind: record.kind,
      name: record.name,
      scope,
    });
  } else if (record.kind === "knowledge-collection") {
    assertExactKeys(record, ["description", "display_name", "kind", "scope", "version"]);
    assertBytes(record.description, 1_024);
    assertBytes(record.display_name, 128);
    if (record.version === undefined) throw toolFailure();
    ownedRecord = Object.freeze({
      description: record.description,
      display_name: record.display_name,
      kind: record.kind,
      scope,
      version: record.version,
    });
  } else if (record.kind === "knowledge-document") {
    assertExactKeys(record, ["collection_id", "content", "display_name", "kind", "scope"]);
    assertBytes(record.content, 262_144);
    assertBytes(record.display_name, 192);
    if (record.collection_id === undefined) throw toolFailure();
    ownedRecord = Object.freeze({
      collection_id: record.collection_id,
      content: record.content,
      display_name: record.display_name,
      kind: record.kind,
      scope,
    });
  } else {
    assertExactKeys(record, ["kind", "manifest", "scope"]);
    if (record.manifest === undefined) throw toolFailure();
    const manifestBytes = utf8Encoder.encode(JSON.stringify(record.manifest)).byteLength;
    if (manifestBytes > 256 * 1_024) throw toolFailure();
    ownedRecord = Object.freeze({
      kind: record.kind,
      manifest: record.manifest,
      scope,
    });
  }

  return Object.freeze({
    expected_revision: parsed.data.expected_revision ?? null,
    operation: "draft-upsert" as const,
    record: ownedRecord,
    record_id: parsed.data.record_id,
  });
}

function ownedMutationOutput(
  value: unknown,
  operation: AgentLibraryMutationInput["operation"],
): AgentLibraryMutationOutput {
  const parsed = mutationOutputSchema.safeParse(value);
  if (!parsed.success) throw new Error("Invalid Agent library response");
  if (
    operation === "delete" &&
    parsed.data.status === "applied" &&
    parsed.data.deleted === true &&
    parsed.data.record_id !== undefined &&
    parsed.data.revision === undefined &&
    parsed.data.approval_id === undefined
  ) {
    return Object.freeze({
      deleted: true,
      record_id: parsed.data.record_id,
      status: "applied" as const,
    });
  }
  if (parsed.data.deleted !== undefined) throw new Error("Invalid Agent library response");
  if (
    parsed.data.status === "applied" &&
    parsed.data.record_id !== undefined &&
    parsed.data.revision !== undefined &&
    parsed.data.approval_id === undefined
  ) {
    return Object.freeze({
      record_id: parsed.data.record_id,
      revision: parsed.data.revision,
      status: "applied" as const,
    });
  }
  if (
    parsed.data.status === "approval_required" &&
    parsed.data.approval_id !== undefined &&
    parsed.data.record_id === undefined &&
    parsed.data.revision === undefined
  ) {
    return Object.freeze({
      approval_id: parsed.data.approval_id,
      status: "approval_required" as const,
    });
  }
  if (
    (parsed.data.status === "conflict" || parsed.data.status === "invalid") &&
    parsed.data.record_id !== undefined &&
    parsed.data.approval_id === undefined &&
    parsed.data.revision === undefined
  ) {
    return Object.freeze({ record_id: parsed.data.record_id, status: parsed.data.status });
  }
  throw new Error("Invalid Agent library response");
}

function capturePort(port: AgentLibraryManagementPort): AgentLibraryManagementPort {
  if (port === null || typeof port !== "object" || Array.isArray(port)) {
    throw new Error("Invalid Agent library port");
  }
  const keys = Reflect.ownKeys(port);
  if (keys.length !== 2 || !keys.includes("list") || !keys.includes("mutate")) {
    throw new Error("Invalid Agent library port");
  }
  const listDescriptor = Object.getOwnPropertyDescriptor(port, "list");
  const mutateDescriptor = Object.getOwnPropertyDescriptor(port, "mutate");
  if (
    listDescriptor === undefined || !("value" in listDescriptor) || typeof listDescriptor.value !== "function" ||
    mutateDescriptor === undefined || !("value" in mutateDescriptor) || typeof mutateDescriptor.value !== "function"
  ) {
    throw new Error("Invalid Agent library port");
  }
  const list = listDescriptor.value as AgentLibraryManagementPort["list"];
  const mutate = mutateDescriptor.value as AgentLibraryManagementPort["mutate"];
  const captured: AgentLibraryManagementPort = {
    async list(input: Parameters<AgentLibraryManagementPort["list"]>[0]) {
      return Reflect.apply(list, undefined, [input]) as Promise<readonly AgentLibraryRecordSummary[]>;
    },
    async mutate(input: AgentLibraryMutationInput) {
      return Reflect.apply(mutate, undefined, [input]) as Promise<AgentLibraryMutationOutput>;
    },
  };
  return Object.freeze(captured);
}

export function createLibraryToolDefinitions(portValue: AgentLibraryManagementPort): readonly [
  ToolDefinition<LibraryReadToolInput, LibraryReadToolOutput>,
  ToolDefinition<LibraryDraftUpsertToolInput, LibraryMutationToolOutput>,
  ToolDefinition<LibraryChangeRequestToolInput, LibraryMutationToolOutput>,
] {
  const port = capturePort(portValue);
  const readTool = Object.freeze({
    approval: "never",
    async execute(input: LibraryReadToolInput, context: ToolContext) {
      context.cancellation.throwIfAborted();
      const scope = ownedScope(input.scope);
      const records = await port.list({ kind: input.kind, limit: input.limit, scope });
      return readOutputSchema.parse({ records: [...records].slice(0, input.limit) });
    },
    id: "library.read",
    idempotency: "safe",
    inputSchema: libraryReadToolInputSchema,
    outputSchema: readOutputSchema,
    sideEffect: "none",
    trace: "input",
    version: "1.0.0",
  } satisfies ToolDefinition<LibraryReadToolInput, LibraryReadToolOutput>);
  const draftUpsertTool = Object.freeze({
    approval: "conditional",
    async execute(input: LibraryDraftUpsertToolInput, context: ToolContext) {
      context.cancellation.throwIfAborted();
      const mutation = ownedDraftInput(input);
      const output = ownedMutationOutput(await port.mutate(mutation), mutation.operation);
      await context.trace.emit({
        operation: mutation.operation,
        record_id: mutation.record_id,
        status: output.status,
        tool_operation: "library.draft-upsert",
      });
      return output;
    },
    id: "library.draft-upsert",
    idempotency: "keyed",
    inputSchema: libraryDraftUpsertToolInputSchema as z.ZodType<LibraryDraftUpsertToolInput>,
    outputSchema: mutationOutputSchema,
    sideEffect: "local-write",
    trace: "summary-only",
    version: "1.0.0",
  } satisfies ToolDefinition<LibraryDraftUpsertToolInput, LibraryMutationToolOutput>);
  const changeRequestTool = Object.freeze({
    approval: "conditional",
    async execute(input: LibraryChangeRequestToolInput, context: ToolContext) {
      context.cancellation.throwIfAborted();
      const scopeFreeInput = Object.freeze({
        expected_revision: input.expected_revision,
        operation: input.operation,
        record_id: input.record_id,
      });
      const output = ownedMutationOutput(await port.mutate(scopeFreeInput), scopeFreeInput.operation);
      await context.trace.emit({
        operation: input.operation,
        record_id: input.record_id,
        status: output.status,
        tool_operation: "library.change-request",
      });
      return output;
    },
    id: "library.change-request",
    idempotency: "keyed",
    inputSchema: libraryChangeRequestToolInputSchema,
    outputSchema: mutationOutputSchema,
    sideEffect: "local-write",
    trace: "summary-only",
    version: "1.0.0",
  } satisfies ToolDefinition<LibraryChangeRequestToolInput, LibraryMutationToolOutput>);

  return Object.freeze([readTool, draftUpsertTool, changeRequestTool]);
}

export type {
  LibraryChangeRequestToolInput,
  LibraryDraftUpsertToolInput,
  LibraryMutationToolOutput,
  LibraryReadToolInput,
  LibraryReadToolOutput,
};
