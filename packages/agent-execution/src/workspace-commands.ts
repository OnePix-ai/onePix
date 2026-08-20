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

export interface AgentWorkspacePort {
  list(path: string | undefined, signal: AbortSignal): Promise<readonly AgentWorkspaceEntryV1[]>;
  readText(path: string, maxBytes: number, signal: AbortSignal): Promise<AgentWorkspaceReadResultV1>;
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
  return Object.freeze([list, read, write]);
}
