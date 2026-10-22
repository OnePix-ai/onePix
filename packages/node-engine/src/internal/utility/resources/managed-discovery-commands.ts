import { z } from "zod";
import type { AgentCommandDefinition } from "@onepix/agent-execution";
import { creationManagedResourceDirectorySchema, type CreationManagedResourceDirectory } from "@onepix/agent-contracts";
import { resourceCatalogCursorSchema, type CreationStage } from "@onepix/domain";
import type { CreationResourceExecutionBinding } from "../task-session/creation-runner-factory.js";

export const creationManagedDiscoveryInputSchema = z.object({
  schema_version: z.literal(1),
  kind: z.enum(["media", "memory", "style", "knowledge", "skill"]).optional(),
  query: z.string().max(2048).default(""),
  limit: z.number().int().min(1).max(16).default(16),
  cursor: z.union([resourceCatalogCursorSchema, z.string().max(2048)]).optional(),
}).strict().refine(value => !value.cursor || Boolean(value.kind), "Continuation requires one source kind");
export type CreationManagedDiscoveryInput = z.infer<typeof creationManagedDiscoveryInputSchema>;

export function createCreatorManagedDiscoveryCommands(options: {
  readonly binding: CreationResourceExecutionBinding;
  readonly discover: (id: string, request: CreationManagedDiscoveryInput, signal: AbortSignal, stage: CreationStage) => Promise<CreationManagedResourceDirectory>;
}): readonly AgentCommandDefinition<unknown, unknown>[] {
  return [{
    id: "resources.discover", version: "1.0.0", sideEffect: "local-read", approval: "never", idempotency: "safe",
    description: "Discover bounded metadata for media, styles, knowledge, skills and memory in this task's authorized libraries. The initial directory is partial. Continue each coverage next_cursor with the same kind, query and limit, or search that kind by name/summary. Discovered entries have not been read or applied. Read exact resource revisions with resources.read/read-section/read-file, or adopt an exact current media version through assets.adopt. Disabled, unready, explicit-null and explicit selection policies remain authoritative; discovery grants no execution permission.",
    inputSchema: creationManagedDiscoveryInputSchema, outputSchema: creationManagedResourceDirectorySchema,
    async execute(raw, context) {
      const input = creationManagedDiscoveryInputSchema.parse(raw), owned = await options.binding.resolve(context, "execute");
      await owned.revalidate(); context.signal.throwIfAborted();
      const result = await options.discover(owned.task_session_id, input, context.signal, owned.action.stage);
      await owned.revalidate(); context.signal.throwIfAborted();
      return creationManagedResourceDirectorySchema.parse(result);
    },
  }];
}
