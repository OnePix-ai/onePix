import { z } from "zod";
import { workspaceCommandSchema, workspaceMutationReceiptSchema } from "@onepix/agent-contracts";
import type { AgentCommandDefinition, AgentCommandExecutionContext, AgentCommandReconciliation } from "./command-registry.js";

export interface HostWorkspaceCommandPort {
  execute(input: unknown, context: AgentCommandExecutionContext): Promise<unknown>;
  lookup(input: unknown, context: AgentCommandExecutionContext): Promise<unknown>;
}
const readOperations = new Set(["list", "stat", "search", "read"]);
const mutations = new Set(["write", "patch", "mkdir", "copy", "move", "trash", "restore", "import", "export"]);
/** Host owns path grants; exact scratch-path allocations are intentionally not an authority here. */
export function createHostWorkspaceCommandDefinitions(port: HostWorkspaceCommandPort): readonly AgentCommandDefinition<unknown, unknown>[] {
  return workspaceCommandSchema.options.map(schema => {
    const operation = schema.shape.operation.value;
    const mutation = mutations.has(operation);
    const reconcile = async (input: unknown, context: AgentCommandExecutionContext): Promise<AgentCommandReconciliation> => {
      const receipt = workspaceMutationReceiptSchema.parse(await port.lookup(schema.parse(input), context));
      return { status: receipt.status === "committed" ? "succeeded" : receipt.status === "conflict" || receipt.status === "denied" ? "failed" : "unknown", output: receipt };
    };
    return {
      id: `workspace.${operation}`, version: "1.0.0" as const,
      description: `Perform ${operation} in the authentic task workspace using a root ID and relative path. Read stat to obtain an expected digest before changing existing sources.`,
      approval: mutation ? "conditional" as const : "never" as const,
      idempotency: mutation ? "keyed" as const : "safe" as const,
      sideEffect: readOperations.has(operation) ? "local-read" as const : "local-write" as const,
      inputSchema: schema as z.ZodType<unknown>, outputSchema: z.json(),
      execute: (input: unknown, context: AgentCommandExecutionContext) => port.execute(schema.parse(input), context),
      ...(mutation ? { lookup: reconcile, reconcile } : {}),
    };
  });
}
