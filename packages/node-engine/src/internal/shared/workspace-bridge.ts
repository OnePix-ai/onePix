import { z } from "zod";
import {assetVersionRefSchema, taskSessionIdSchema,taskAgentFileReferenceSchema, workspaceFailureCodeSchema, type WorkspaceFailureCode } from "@onepix/domain";
import {assetWorkspaceCommandSchema, workspaceCommandSchema, type WorkspaceCommandV1 } from "@onepix/agent-contracts";
export type { BrowserResearchMessagePort as WorkspaceMessagePort } from "./browser-research-bridge.js";
const id = z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/u);
const envelope = { schema_version: z.literal(1), generation_id: id, request_id: id };
export const workspaceBridgeCommandSchema = z.object({ schema_version: z.literal(1), request_id: id, timestamp: z.iso.datetime({ offset: true }), type: z.literal("workspace.bridge") }).strict();
export type WorkspaceBridgeCommand = z.infer<typeof workspaceBridgeCommandSchema>;
export const workspaceBridgeRequestSchema = z.discriminatedUnion("kind", [
  z.object({...envelope,kind:z.literal("file-reference-materialize"),session_id:taskSessionIdSchema,reference:taskAgentFileReferenceSchema}).strict(),
  z.object({...envelope,kind:z.literal("asset-directory-admission"),session_id:taskSessionIdSchema,read_version:assetVersionRefSchema.optional()}).strict(),
  z.object({...envelope,kind:z.literal("asset-admission"),preflight_only:z.literal(true).optional(),session_id:taskSessionIdSchema,action_id:id,command:assetWorkspaceCommandSchema,read_version:assetVersionRefSchema.optional()}).strict(),
  z.object({ ...envelope, kind: z.literal("source-refresh"), session_id: taskSessionIdSchema, action_id: id, adoption_id:z.string().regex(/^adoption_[a-f0-9]{26}$/u),expected_revision:z.number().int().safe().min(0).max(Number.MAX_SAFE_INTEGER-1) }).strict(),
  z.object({ ...envelope, kind: z.literal("source-admission"), session_id: taskSessionIdSchema, action_id: id, import_operation_id: z.string().regex(/^[a-f0-9]{64}$/u) }).strict(),
  z.object({ ...envelope, kind: z.literal("describe"), session_id: taskSessionIdSchema }).strict(),
  z.object({ ...envelope, kind: z.literal("skill-grant"), session_id: taskSessionIdSchema }).strict(),
  z.object({ ...envelope, kind: z.literal("execute"), reconcile_import:z.literal(true).optional(), session_id: taskSessionIdSchema, action_id: id, command: workspaceCommandSchema }).strict(),
  z.object({ ...envelope, kind: z.literal("lookup"), session_id: taskSessionIdSchema, action_id: id, command: workspaceCommandSchema }).strict(),
  z.object({ ...envelope, kind: z.literal("cancel") }).strict(),
]);
export const workspaceBridgeResponseSchema = z.discriminatedUnion("status", [
  z.object({ ...envelope, status: z.literal("completed"), result: z.json() }).strict(),
  z.object({ ...envelope, status: z.literal("failed"), code: workspaceFailureCodeSchema }).strict(),
]);

export function isWorkspaceRead(command: WorkspaceCommandV1): boolean {
  return ["list", "stat", "search", "read"].includes(command.operation);
}

export class WorkspaceCommandError extends Error {
  constructor(readonly code: WorkspaceFailureCode) { super(code); }
}

export function workspaceReadFailureCode(error: unknown): WorkspaceFailureCode {
  if (error instanceof Error) {
    const known = workspaceFailureCodeSchema.safeParse(error.message);
    if (known.success) return known.data;
    if (error.message === "workspace_time_expired") return "workspace_operation_timeout";
    if (error.message === "skill_trial_workspace_scope_denied") return "workspace_not_authorized";
    if ("code" in error) {
      // A raw ENOENT can belong to app metadata. Only the held parent can prove absence.
      if (error.code === "PROJECT_FILE_NOT_FOUND") return "workspace_file_not_found";
      if (error.code === "EACCES" || error.code === "EPERM") return "workspace_not_authorized";
      if (error.code === "ETIMEDOUT") return "workspace_operation_timeout";
    }
  }
  return "workspace_operation_outcome_unknown";
}

/** Both the standalone and desktop hosts discard raw exceptions at this boundary.
 * A mutation may already be committed, so only a receipt can resolve its outcome. */
export async function executeWorkspaceCommand<T>(command: unknown, execute: () => Promise<T>): Promise<T> {
  try { return await execute(); }
  catch (error) {
    const parsed = workspaceCommandSchema.safeParse(command);
    throw new WorkspaceCommandError(parsed.success && isWorkspaceRead(parsed.data)
      ? workspaceReadFailureCode(error) : "workspace_operation_outcome_unknown");
  }
}
export function workspaceMessageData(event: unknown): unknown { return event && typeof event === "object" && "data" in event ? event.data : event; }
export function boundedWorkspaceMessage(value: unknown): boolean { try { return JSON.stringify(value).length <= 2097152; } catch { return false; } }
