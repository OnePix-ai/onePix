import { createHash } from "node:crypto";
import type { AgentCommandDefinition, AgentCommandExecutionContext } from "@onepix/agent-execution";
import { snapshotResourceAccessContext, type ResourceAccessContext } from "@onepix/application";
import type { ResourceToolkit, ResourceToolkitContext } from "@onepix/library-management";

export interface ResourceAgentCommandDependencies {
  readonly toolkit: ResourceToolkit;
  /** Resolve the original host session/workspace binding, never model-supplied scope or actor. */
  access(context: AgentCommandExecutionContext): Promise<Omit<ResourceAccessContext, "actor">>;
  now(): string;
  /** Host-issued durable operation identity for original user management intents. */
  operationId?(context: AgentCommandExecutionContext): string;
  /** Keep the original host execution binding active across every asynchronous operation. */
  withinExecution?<T>(context: AgentCommandExecutionContext, phase: "execute" | "lookup" | "reconcile", invoke: () => Promise<T>): Promise<T>;
}

export function createResourceAgentCommands(deps: ResourceAgentCommandDependencies): readonly AgentCommandDefinition<unknown, unknown>[] {
  const within = <T>(context: AgentCommandExecutionContext, phase: "execute" | "lookup" | "reconcile", invoke: () => Promise<T>): Promise<T> =>
    deps.withinExecution ? deps.withinExecution(context, phase, invoke) : invoke();
  return deps.toolkit.operations.map(operation => {
    const write = operation.effect === "mutation";
    const resolveContext = async (context: AgentCommandExecutionContext): Promise<ResourceToolkitContext> => {
      context.signal.throwIfAborted();
      const access = snapshotResourceAccessContext({ ...await deps.access(context), actor: "agent" });
      context.signal.throwIfAborted();
      if (!write) return { access };
      if (!context.request.idempotency_key) throw new Error("resource_command_original_key_required");
      // Exclude mutable payloads: reusing this original host identity with changed intent must conflict.
      const digest = createHash("sha256").update(JSON.stringify([
        "resource-agent-operation-v1", context.request.task_id, context.request.command, context.request.idempotency_key,
      ])).digest("hex");
      return { access, mutation: { ...access, operation_id: deps.operationId?.(context) ?? `resource_operation_${digest}`, timestamp: deps.now() } };
    };
    const execute = async (input: unknown, context: AgentCommandExecutionContext) => operation.execute(input, await resolveContext(context));
    return Object.freeze({ id: operation.id, version: "1.0.0" as const, description: operation.description,
      inputSchema: operation.inputSchema, outputSchema: operation.outputSchema,
      outcomeStatus: (output:unknown) => {
        // The toolkit schema has already validated the formal ResourceResult envelope.
        const result=output as {status:"ok";value:unknown}|{status:"error";error:{code:string}};
        if(result.status==="error")return result.error.code==="recovery_required"?"unknown" as const:"failed" as const;
        const value=result.value;
        if(write&&value&&typeof value==="object"&&"settlement" in value&&value.settlement==="pending")return "running" as const;
        return "succeeded" as const;
      },
      sideEffect: write ? "local-write" as const : "local-read" as const,
      approval: write ? "conditional" as const : "never" as const,
      idempotency: write ? "keyed" as const : "safe" as const,
      execute: async (input: unknown, context: AgentCommandExecutionContext) => within(context, "execute", () => execute(input, context)),
      ...(operation.lookup ? { lookup: async (input: unknown, context: AgentCommandExecutionContext) => within(context, "lookup", async () => {
        const output = await operation.lookup!(input, await resolveContext(context));
        return output === undefined ? undefined : { status: "succeeded" as const, output };
      }) } : {}),
      ...(write ? { reconcile: async (input: unknown, context: AgentCommandExecutionContext) => within(context, "lookup", async () => {
        const output=await operation.lookup?.(input,await resolveContext(context));
        return output===undefined?{status:"unknown" as const,output:{reason:"resource_original_receipt_unavailable"}}:{status:"succeeded" as const,output};
      }) } : {}),
    });
  });
}
