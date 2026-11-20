import { z } from "zod";
import {assetVersionRefSchema, taskSessionIdSchema,taskAgentFileReferenceSchema } from "@onepix/domain";
import {assetWorkspaceCommandSchema, workspaceCommandSchema } from "@onepix/agent-contracts";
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
  z.object({ ...envelope, status: z.literal("failed"), code: z.literal("workspace_operation_unavailable") }).strict(),
]);
export function workspaceMessageData(event: unknown): unknown { return event && typeof event === "object" && "data" in event ? event.data : event; }
export function boundedWorkspaceMessage(value: unknown): boolean { try { return JSON.stringify(value).length <= 2097152; } catch { return false; } }
