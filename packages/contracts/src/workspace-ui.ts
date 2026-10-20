import { z } from "zod";
import { taskIdSchema, taskSessionIdSchema } from "@onepix/domain";
import { workspacePathPermissionsSchema, workspaceRelativePathSchema } from "@onepix/agent-contracts";
import { workspaceFileScopeSchema } from "./project.js";
const prefixes = z.array(z.union([z.literal(""), workspaceRelativePathSchema])).max(32);
export const workspaceGrantViewSchema = z.object({ schema_version: z.literal(1), root_id: z.string().min(1).max(128), task_id: taskIdSchema, output_prefix: workspaceRelativePathSchema, writable_prefixes: prefixes, revoked: z.boolean(), source_read_revoked: z.boolean().optional(), path_permissions: workspacePathPermissionsSchema.optional(), revision: z.number().int().nonnegative() }).strict();
export type WorkspaceGrantViewV1 = z.infer<typeof workspaceGrantViewSchema>;
export const workspaceGrantGetSchema = z.object({ task_session_id: taskSessionIdSchema }).strict();
export const workspaceGrantUpdateSchema = z.object({ task_session_id: taskSessionIdSchema, expected_revision: z.number().int().nonnegative(), writable_prefixes: prefixes, revoked: z.boolean(), source_read_revoked: z.boolean().optional(), path_permissions: workspacePathPermissionsSchema.optional() }).strict();
export const workspaceFilesChangedSchema = z.object({ schema_version: z.literal(1), scope: workspaceFileScopeSchema, paths: z.array(workspaceRelativePathSchema).min(1).max(4).optional() }).strict();

export {assetFileSummarySchema,summarizeAssetManifest,type AssetFileSummaryV1} from "./asset-ui.js";
