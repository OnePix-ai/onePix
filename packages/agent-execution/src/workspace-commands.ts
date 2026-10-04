import { z } from "zod";

import type { AgentCommandDefinition } from "./command-registry.js";
import { relativeWorkspacePathSchema } from "./contracts.js";

const MAX_WORKSPACE_TEXT_BYTES = 256 * 1_024;

const workspaceEntrySchema = z.object({
  kind: z.enum(["directory", "file"]),
  path: relativeWorkspacePathSchema,
  size_bytes: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
}).strict();

const workspaceListInputSchema = z.object({
  path: relativeWorkspacePathSchema.optional(),
}).strict();

const workspaceListOutputSchema = z.array(workspaceEntrySchema).max(1_024);

const workspaceReadInputSchema = z.object({
  max_bytes: z.number().int().min(1).max(MAX_WORKSPACE_TEXT_BYTES),
  path: relativeWorkspacePathSchema,
}).strict();

const workspaceReadOutputSchema = z.object({
  bytes: z.number().int().min(0).max(MAX_WORKSPACE_TEXT_BYTES),
  content: z.string().max(MAX_WORKSPACE_TEXT_BYTES),
  digest: z.string().regex(/^[a-f0-9]{64}$/u),
  truncated: z.boolean(),
}).strict();

const workspaceWriteInputSchema = z.object({
  content: z.string().max(MAX_WORKSPACE_TEXT_BYTES),
  path: relativeWorkspacePathSchema,
}).strict();

const workspaceWriteOutputSchema = z.object({
  bytes: z.number().int().min(0).max(MAX_WORKSPACE_TEXT_BYTES),
  digest: z.string().regex(/^[a-f0-9]{64}$/u),
  path: relativeWorkspacePathSchema,
}).strict();

const workspacePathMutationInputSchema = z.object({
  path: relativeWorkspacePathSchema,
}).strict();

const workspaceCreateDirectoryOutputSchema = z.object({
  created: z.literal(true),
  path: relativeWorkspacePathSchema,
}).strict();

const workspaceMoveInputSchema = z.object({
  from: relativeWorkspacePathSchema,
  to: relativeWorkspacePathSchema,
}).strict().refine((value) => value.from !== value.to, {
  message: "Workspace move source and destination must differ",
});

const workspaceMoveOutputSchema = z.object({
  from: relativeWorkspacePathSchema,
  moved: z.literal(true),
  to: relativeWorkspacePathSchema,
}).strict();

const workspaceRemoveInputSchema = workspacePathMutationInputSchema.extend({
  recursive: z.boolean(),
}).strict();

const workspaceRemoveOutputSchema = z.object({ removed: z.literal(true) }).strict();

export interface AgentWorkspaceEntryV1 {
  readonly kind: "directory" | "file";
  readonly path: string;
  readonly size_bytes: number;
}

export interface AgentWorkspaceReadResultV1 {
  readonly bytes: number;
  readonly content: string;
  readonly digest: string;
  readonly truncated: boolean;
}

export interface AgentWorkspaceWriteResultV1 {
  readonly bytes: number;
  readonly digest: string;
  readonly path: string;
}

export interface AgentWorkspaceCreateDirectoryResultV1 {
  readonly created: true;
  readonly path: string;
}

export interface AgentWorkspaceMoveResultV1 {
  readonly from: string;
  readonly moved: true;
  readonly to: string;
}

export interface AgentWorkspacePort {
  createDirectory?(
    path: string,
    signal: AbortSignal,
  ): Promise<AgentWorkspaceCreateDirectoryResultV1>;
  list(path: string | undefined, signal: AbortSignal): Promise<readonly AgentWorkspaceEntryV1[]>;
  move?(
    source: string,
    destination: string,
    signal: AbortSignal,
  ): Promise<AgentWorkspaceMoveResultV1>;
  readText(path: string, maxBytes: number, signal: AbortSignal): Promise<AgentWorkspaceReadResultV1>;
  remove?(
    path: string,
    recursive: boolean,
    signal: AbortSignal,
  ): Promise<{ readonly removed: true }>;
  writeText(path: string, content: string, signal: AbortSignal): Promise<AgentWorkspaceWriteResultV1>;
}

export function createWorkspaceCommandDefinitions(
  workspace: AgentWorkspacePort,
): readonly AgentCommandDefinition<unknown, unknown>[] {
  const list: AgentCommandDefinition<z.infer<typeof workspaceListInputSchema>, unknown> = {
    approval: "never",
    description: "List bounded entries in the current Agent run workspace.",
    async execute(input, context) {
      return workspace.list(input.path, context.signal);
    },
    id: "workspace.list",
    idempotency: "safe",
    inputSchema: workspaceListInputSchema,
    outputSchema: workspaceListOutputSchema,
    sideEffect: "local-read",
    version: "1.0.0",
  };
  const read: AgentCommandDefinition<z.infer<typeof workspaceReadInputSchema>, unknown> = {
    approval: "never",
    description: "Read bounded UTF-8 text from the current Agent run workspace.",
    async execute(input, context) {
      return workspace.readText(input.path, input.max_bytes, context.signal);
    },
    id: "workspace.read-text",
    idempotency: "safe",
    inputSchema: workspaceReadInputSchema,
    outputSchema: workspaceReadOutputSchema,
    sideEffect: "local-read",
    version: "1.0.0",
  };
  const write: AgentCommandDefinition<z.infer<typeof workspaceWriteInputSchema>, unknown> = {
    approval: "conditional",
    description: "Atomically write bounded UTF-8 text to an allocated Agent run path.",
    async execute(input, context) {
      if (!context.task.allocated_write_paths.includes(input.path)) {
        throw new Error("Agent workspace write path was not allocated to the worker");
      }
      if (new TextEncoder().encode(input.content).byteLength > MAX_WORKSPACE_TEXT_BYTES) {
        throw new Error("Agent workspace write exceeds the UTF-8 byte limit");
      }
      return workspace.writeText(input.path, input.content, context.signal);
    },
    id: "workspace.write-text",
    idempotency: "keyed",
    inputSchema: workspaceWriteInputSchema,
    outputSchema: workspaceWriteOutputSchema,
    sideEffect: "local-write",
    version: "1.0.0",
  };
  const mutations: AgentCommandDefinition<unknown, unknown>[] = [];
  if (workspace.createDirectory !== undefined) {
    mutations.push({
      approval: "conditional",
      description: "Create an allocated directory path in the current Agent run workspace.",
      async execute(input, context) {
        const parsed = workspacePathMutationInputSchema.parse(input);
        assertAllocatedPath(parsed.path, context.task.allocated_write_paths);
        return workspace.createDirectory!(parsed.path, context.signal);
      },
      id: "workspace.create-directory",
      idempotency: "keyed",
      inputSchema: workspacePathMutationInputSchema,
      outputSchema: workspaceCreateDirectoryOutputSchema,
      sideEffect: "local-write",
      version: "1.0.0",
    });
  }
  if (workspace.move !== undefined) {
    mutations.push({
      approval: "conditional",
      description: "Move or rename one allocated path inside the current Agent run workspace.",
      async execute(input, context) {
        const parsed = workspaceMoveInputSchema.parse(input);
        assertAllocatedPath(parsed.from, context.task.allocated_write_paths);
        assertAllocatedPath(parsed.to, context.task.allocated_write_paths);
        return workspace.move!(parsed.from, parsed.to, context.signal);
      },
      id: "workspace.move",
      idempotency: "keyed",
      inputSchema: workspaceMoveInputSchema,
      outputSchema: workspaceMoveOutputSchema,
      sideEffect: "local-write",
      version: "1.0.0",
    });
  }
  if (workspace.remove !== undefined) {
    mutations.push({
      approval: "conditional",
      description: "Remove one allocated file or directory from the current Agent run workspace.",
      async execute(input, context) {
        const parsed = workspaceRemoveInputSchema.parse(input);
        assertAllocatedPath(parsed.path, context.task.allocated_write_paths);
        return workspace.remove!(parsed.path, parsed.recursive, context.signal);
      },
      id: "workspace.remove",
      idempotency: "keyed",
      inputSchema: workspaceRemoveInputSchema,
      outputSchema: workspaceRemoveOutputSchema,
      sideEffect: "local-write",
      version: "1.0.0",
    });
  }
  return Object.freeze([list, read, write, ...mutations]);
}

function assertAllocatedPath(path: string, allocated: readonly string[]): void {
  if (!allocated.includes(path)) {
    throw new Error("Agent workspace mutation path was not allocated to the worker");
  }
}
