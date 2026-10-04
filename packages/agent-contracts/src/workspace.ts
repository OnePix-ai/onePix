import { nativeFileIdentitySchema } from "@onepix/domain";
import { z } from "zod";
import { resourceRefSchema, taskIdSchema, taskSessionIdSchema } from "@onepix/domain";

const digest = z.string().regex(/^[a-f0-9]{64}$/u);
const opaque = z.string().regex(/^[a-z][a-z0-9_]{1,127}$/u);
const safePath = (value: string) => value.length <= 4096 && !/[\\\u0000-\u001f\u007f:]/u.test(value) &&
  value.split("/").length <= 32 && value.split("/").every(part => part.length > 0 && part !== "." && part !== ".." &&
    !part.startsWith(".") && !/^(?:node_modules|onepix-legacy|legacy-source)$/iu.test(part));
export const workspaceRelativePathSchema = z.string().min(1).max(4096).refine(safePath);
const prefix = z.union([z.literal(""), workspaceRelativePathSchema]);
export const workspaceOperationSchema = z.enum(["list", "stat", "search", "read", "write", "patch", "mkdir", "copy", "move", "trash", "restore", "import", "export"]);
const base = { schema_version: z.literal(1), root_id: opaque };
const path = { ...base, path: workspaceRelativePathSchema };
const sourceKind = z.enum(["file", "directory"]).default("file");
const text = z.string().max(262144).refine(value => new TextEncoder().encode(value).byteLength <= 262144);
export const workspaceCommandSchema = z.discriminatedUnion("operation", [
  z.object({ ...base, operation: z.literal("list"), path: prefix, cursor: z.string().max(128).nullable() }).strict(),
  z.object({ ...path, operation: z.literal("stat") }).strict(),
  z.object({ ...base, operation: z.literal("search"), path: prefix, query: z.string().max(256), max_entries: z.number().int().min(1).max(5000), max_results: z.number().int().min(1).max(200) }).strict(),
  z.object({ ...path, operation: z.literal("read"), offset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER), length: z.number().int().min(1).max(262144) }).strict(),
  z.object({ ...path, operation: z.literal("write"), text, expected_sha256: digest.nullable() }).strict(),
  z.object({ ...path, operation: z.literal("patch"), expected_sha256: digest, edits: z.array(z.object({ start: z.number().int().min(0).max(262144), end: z.number().int().min(0).max(262144), text }).strict()).min(1).max(128) }).strict(),
  z.object({ ...path, operation: z.literal("mkdir") }).strict(),
  z.object({ ...path, operation: z.literal("copy"), source_kind: sourceKind, destination: workspaceRelativePathSchema, expected_sha256: digest }).strict(),
  z.object({ ...path, operation: z.literal("move"), source_kind: sourceKind, destination: workspaceRelativePathSchema, expected_sha256: digest }).strict(),
  z.object({ ...path, operation: z.literal("trash"), source_kind: sourceKind, expected_sha256: digest }).strict(),
  z.object({ ...path, operation: z.literal("restore"), source_kind: sourceKind, trash_operation_id: digest, expected_sha256: digest }).strict(),
  z.object({ ...path, operation: z.literal("import"), expected_sha256: digest }).strict(),
  z.object({ ...path, operation: z.literal("export"), resource: resourceRefSchema }).strict(),
]);
export type WorkspaceCommandV1 = z.infer<typeof workspaceCommandSchema>;
export type WorkspaceOperation = z.infer<typeof workspaceOperationSchema>;

/** Trusted host binding, never part of a model command. Reload authoritative grant at commit. */
export const workspaceDirectoryGrantSchema = z.object({
  schema_version: z.literal(1), grant_id: opaque, root_id: opaque,
  root_revision: z.number().int().nonnegative(), root_identity: nativeFileIdentitySchema,
  task_id: taskIdSchema, session_id: opaque,
  readable_prefixes: z.array(prefix).min(1).max(32), writable_prefixes: z.array(prefix).max(32),
  protected_prefixes: z.array(workspaceRelativePathSchema).max(32).optional(),
  operations: z.array(workspaceOperationSchema).min(1).max(13),
  expires_at: z.iso.datetime(), revision: z.number().int().nonnegative(),
  max_operations: z.number().int().min(1).max(1000), max_bytes: z.number().int().min(1).max(1073741824),
}).strict();
export type WorkspaceDirectoryGrantV1 = z.infer<typeof workspaceDirectoryGrantSchema>;
export function workspacePrefixContains(prefix: string, path: string): boolean {
  return prefix === "" || path === prefix || path.startsWith(`${prefix}/`);
}
export function workspaceGrantAllows(grant: WorkspaceDirectoryGrantV1, command: WorkspaceCommandV1, now: number): boolean {
  if (!Number.isFinite(now) || now >= Date.parse(grant.expires_at) || grant.root_id !== command.root_id || !grant.operations.includes(command.operation)) return false;
  const readable = (path: string) => grant.readable_prefixes.some(prefix => workspacePrefixContains(prefix, path));
  const writable = (path: string) => grant.writable_prefixes.some(prefix => workspacePrefixContains(prefix, path)) &&
    !(grant.protected_prefixes ?? []).some(protectedPath => workspacePrefixContains(protectedPath, path) || workspacePrefixContains(path, protectedPath));
  switch (command.operation) {
    case "list": case "stat": case "search": case "read": case "import": return readable(command.path);
    case "copy": return readable(command.path) && writable(command.destination);
    case "move": return writable(command.path) && writable(command.destination);
    default: return writable(command.path);
  }
}

export const workspaceMutationReceiptSchema = z.object({
  schema_version: z.literal(1), operation_id: digest, binding_sha256: digest,
  status: z.enum(["committed", "retained", "conflict", "denied", "missing"]),
  sha256: digest.nullable(), byte_count: z.number().int().min(0).max(1073741824),
  trash_operation_id: digest.optional(),
  resource: resourceRefSchema.optional(),
  display_name: z.string().min(1).max(4096).optional(),
}).strict();
export type WorkspaceMutationReceiptV1 = z.infer<typeof workspaceMutationReceiptSchema>;

export const workspaceOutputOwnerRefSchema = z.object({ schema_version: z.literal(1), task_session_id: taskSessionIdSchema, task_id: taskIdSchema, original_sha256: digest }).strict();
export type WorkspaceOutputOwnerRefV1 = z.infer<typeof workspaceOutputOwnerRefSchema>;
