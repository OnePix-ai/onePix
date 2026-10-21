import { z } from "zod";
import { assetWorkspaceCommandSchema,workspaceCommandSchema, workspaceMutationReceiptSchema } from "@onepix/agent-contracts";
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

export function createHostAssetCommandDefinitions(port:{reconcile?(input:unknown,context:AgentCommandExecutionContext):Promise<AgentCommandReconciliation|undefined>;execute(input:unknown,context:AgentCommandExecutionContext):Promise<unknown>;lookup(input:unknown,context:AgentCommandExecutionContext):Promise<AgentCommandReconciliation|undefined>}):readonly AgentCommandDefinition<unknown,unknown>[] {
 return assetWorkspaceCommandSchema.options.map(schema=>{
  const operation=schema.shape.operation.value,read=operation==="query";
  return{id:`assets.${operation}`,version:"1.0.0" as const,description:operation==="query"?"Find exact reusable asset versions in host-authorized scopes. Existence, views, adoption, consumer support and assessment are separate. Use returned version identities, never guessed paths or latest names.":`Perform authorized asset ${operation} through the immutable asset owner. Supply the exact version. Adoption returns fresh current-task references; archive preserves history.`,approval:read?"never" as const:"conditional" as const,idempotency:read?"safe" as const:"keyed" as const,sideEffect:read?"local-read" as const:"local-write" as const,inputSchema:schema as z.ZodType<unknown>,outputSchema:z.json(),execute:(input:unknown,context:AgentCommandExecutionContext)=>port.execute(schema.parse(input),context),...(!read?{lookup:(input:unknown,context:AgentCommandExecutionContext)=>port.lookup(schema.parse(input),context),reconcile:async(input:unknown,context:AgentCommandExecutionContext)=>await (port.reconcile?port.reconcile(schema.parse(input),context):port.lookup(schema.parse(input),context))??{status:"unknown" as const,output:{status:"unknown"}}}:{})};
 });
}
