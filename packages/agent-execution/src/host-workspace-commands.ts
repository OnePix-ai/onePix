import { z } from "zod";
import { assetWorkspaceCommandSchema,workspaceCommandSchema, workspaceMutationReceiptSchema } from "@onepix/agent-contracts";
import type { AgentCommandDefinition, AgentCommandExecutionContext, AgentCommandReconciliation } from "./command-registry.js";

export interface HostWorkspaceCommandPort {
  execute(input: unknown, context: AgentCommandExecutionContext): Promise<unknown>;
  lookup(input: unknown, context: AgentCommandExecutionContext): Promise<unknown>;
  reconcileImport?(input: unknown, context: AgentCommandExecutionContext): Promise<unknown>;
}
const readOperations = new Set(["list", "stat", "search", "read"]);
const mutations = new Set(["write", "patch", "mkdir", "copy", "move", "trash", "restore", "import", "export"]);
/** Host owns path grants; exact scratch-path allocations are intentionally not an authority here. */
export function createHostWorkspaceCommandDefinitions(port: HostWorkspaceCommandPort): readonly AgentCommandDefinition<unknown, unknown>[] {
  return workspaceCommandSchema.options.map(schema => {
    const operation = schema.shape.operation.value;
    const mutation = mutations.has(operation);
    const observe = (result: unknown): AgentCommandReconciliation => {
      const receipt = workspaceMutationReceiptSchema.parse(result);
      return { status: receipt.status === "committed" ? "succeeded" : receipt.status === "conflict" || receipt.status === "denied" ? "failed" : "unknown", output: receipt };
    };
    const lookup = async (input: unknown, context: AgentCommandExecutionContext) => observe(await port.lookup(schema.parse(input), context));
    const reconcile = operation === "import" && port.reconcileImport
      ? async (input: unknown, context: AgentCommandExecutionContext) => observe(await port.reconcileImport!(schema.parse(input), context)) : lookup;
    return {
      id: `workspace.${operation}`, version: "1.0.0" as const,
      description: operation==="import"
        ? "Import one authorized workspace file by root ID, relative path and workspace.stat digest. Reuse matching file_references or verified current-work receipts when supported. For a new workspace media artifact, pass the committed operation_id to creation.source.adopt. Reconcile unknown results before retrying."
        : `Perform ${operation} in the authentic task workspace using a root ID and relative path. Read stat to obtain an expected digest before changing existing sources.`,
      approval: mutation ? "conditional" as const : "never" as const,
      idempotency: mutation ? "keyed" as const : "safe" as const,
      sideEffect: readOperations.has(operation) ? "local-read" as const : "local-write" as const,
      inputSchema: schema as z.ZodType<unknown>, outputSchema: z.json(),
      execute: (input: unknown, context: AgentCommandExecutionContext) => port.execute(schema.parse(input), context),
      ...(mutation?{outcomeStatus:(output:unknown)=>{
        const receipt=workspaceMutationReceiptSchema.parse(output);
        return receipt.status==="committed"?"succeeded" as const:receipt.status==="denied"||receipt.status==="conflict"?"failed" as const:"unknown" as const;
      }}:{}),
      ...(mutation ? { lookup, reconcile } : {}),
    };
  });
}

export function createHostAssetCommandDefinitions(port:{settlePreflight?:AgentCommandDefinition<unknown,unknown>["settlePreflight"];reconcile?(input:unknown,context:AgentCommandExecutionContext):Promise<AgentCommandReconciliation|undefined>;execute(input:unknown,context:AgentCommandExecutionContext):Promise<unknown>;lookup(input:unknown,context:AgentCommandExecutionContext):Promise<AgentCommandReconciliation|undefined>}):readonly AgentCommandDefinition<unknown,unknown>[] {
 return assetWorkspaceCommandSchema.options.map(schema=>{
  const operation=schema.shape.operation.value,read=operation==="query"||operation==="impact",guide:Partial<Record<typeof operation,string>>={adopt:"Adopt an exact published version only when assets.query reports adoptable=true and availability=available. A missing, changed, damaged or root-unbound source must be located or replaced, never retried unchanged. Reuse verified receipts for the same exact version and work. Combine related verified image bindings in one revise_document when review and dependency rules permit. Adoption cannot repair sources or expand permissions.",copy:"Copy an exact published asset into a new independently owned identity in the current host scope. Source bytes and historical references remain unchanged. Requires original user library-management intent.",edit:"Edit a named asset into the next immutable revision using its exact selected head as CAS. Supports name, descriptive metadata and replacement of media-only assets from an exact current-task ResourceRef. Replacement is natively measured and published independently; subject closure replacement is refused.",restore:"Restore an archived exact version without generation. Supply expected_lifecycle_revision from assets.impact; retries return the original durable receipt.",archive:"Archive an exact asset version reversibly with expected_lifecycle_revision from assets.impact. Media and historical exact references remain retained. Requires original user library-management intent.",impact:"Inspect the lifecycle revision and redacted reference impact of an exact asset version. Read-only; restricted references reveal no foreign scope details.",export:"Snapshot an exact portable asset version into owned resource references. Then use the existing workspace.mkdir/export commands for each returned path and write asset-transfer.v1.json last. Snapshot-ready does not mean the directory was exported.",import:"Publish a portable asset package using the header and every exact entry ResourceRef captured by workspace.import in this work. Supply a new asset_id. Claims stay imported and unverified locally; target scope comes only from the host.",register:"Register already owned media under a new asset_id, with native measured metadata and no model calls. Capture the original through workspace.import first; target scope comes only from the host.",promote:"Derive a new immutable global asset identity from an exact published version. Requires the native user's global-publication consent and independent source read permission. Source version remains unchanged."};
  return{id:`assets.${operation}`,version:"1.0.0" as const,description:guide[operation]??(operation==="query"?"Find exact reusable asset versions in host-authorized scopes. Supply query.name with query.match=semantic to rank scene, camera or sound concepts in names, descriptions and tags. Default literal searches names. Match terms are hints. Existence, views, adoption, consumer support and assessment are separate. Use returned version identities, never guessed paths or latest names. Only items with adoptable=true and availability=available can be adopted; unavailable rows are diagnostic, not usable references.":`Perform authorized asset ${operation} through the immutable asset owner. Supply the exact version. Adoption returns fresh current-task references; archive preserves history.`),approval:read?"never" as const:"conditional" as const,idempotency:read?"safe" as const:"keyed" as const,sideEffect:read?"local-read" as const:"local-write" as const,inputSchema:schema as z.ZodType<unknown>,outputSchema:z.json(),outcomeStatus:(output:unknown)=>{const rejected=z.object({saved:z.literal(false),applied:z.literal(false),rejection:z.object({code:z.string(),reason:z.string()})}).passthrough().safeParse(output);return rejected.success?"failed" as const:"succeeded" as const;},execute:(input:unknown,context:AgentCommandExecutionContext)=>port.execute(schema.parse(input),context),...((operation==="adopt"||operation==="promote"||operation==="copy")&&port.settlePreflight?{settlePreflight:(input:unknown,context:AgentCommandExecutionContext)=>port.settlePreflight!(schema.parse(input),context)}:{}),...(!read?{lookup:(input:unknown,context:AgentCommandExecutionContext)=>port.lookup(schema.parse(input),context),reconcile:async(input:unknown,context:AgentCommandExecutionContext)=>await (port.reconcile?port.reconcile(schema.parse(input),context):port.lookup(schema.parse(input),context))??{status:"unknown" as const,output:{status:"unknown"}}}:{})};
 });
}
