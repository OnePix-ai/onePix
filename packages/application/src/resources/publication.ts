import { z } from "zod";
import { isoDateTimeSchema, resourceOperationIdSchema, resourceRevisionRefSchema, resourceScopeSchema, sameResourceScope, sha256Schema, type ResourceRevisionRef } from "@onepix/domain";
import type { ResourceAccessContext, ResourceResult } from "./contracts.js";

/** Original committed writer of this exact content, independent of later lifecycle changes. */
export const resourceRevisionPublicationSchema = z.object({
  schema_version: z.literal(1), ref: resourceRevisionRefSchema,
  actor: z.enum(["user", "agent", "system"]), task_scope: resourceScopeSchema,
  operation_id: resourceOperationIdSchema, command_digest: sha256Schema, committed_at: isoDateTimeSchema,
}).strict().refine(value => value.ref.scope.kind === "global" || sameResourceScope(value.ref.scope, value.task_scope), "Original writer scope must include the published resource");
export type ResourceRevisionPublication = z.infer<typeof resourceRevisionPublicationSchema>;
export interface ResourceRevisionPublicationPort {
  /** Missing publication is not author confirmation; this port never infers actor from metadata.origin. */
  readPublication(context: ResourceAccessContext, ref: ResourceRevisionRef): Promise<ResourceResult<ResourceRevisionPublication | undefined>>;
}
