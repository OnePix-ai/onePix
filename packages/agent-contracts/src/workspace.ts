import {creationAssetReferencesSchema,assetLibraryMetadataSchema,assetCatalogQuerySchema,assetVersionRefSchema,assetRootBindingSchema,resourceScopeSchema, nativeFileIdentitySchema } from "@onepix/domain";
import { z } from "zod";
import { resourceRefSchema, taskIdSchema, taskSessionIdSchema } from "@onepix/domain";

const digest = z.string().regex(/^[a-f0-9]{64}$/u);
const opaque = z.string().regex(/^[a-z][a-z0-9_]{1,127}$/u);
const safePath = (value: string) => value.length <= 4096 && !/[\\\u0000-\u001f\u007f:]/u.test(value) &&
  value.split("/").length <= 32 && value.split("/").every(part => part.length > 0 && part !== "." && part !== ".." &&
    !part.startsWith(".") && !/^(?:node_modules|onepix-legacy|legacy-source)$/iu.test(part));
export const workspaceRelativePathSchema = z.string().min(1).max(4096).refine(safePath);
const prefix = z.union([z.literal(""), workspaceRelativePathSchema]);
export const workspacePathPermissionSchema = z.object({ schema_version: z.literal(1), path: prefix, read: z.boolean().optional(), write: z.boolean().optional() }).strict()
  .refine(value => value.read !== undefined || value.write !== undefined, "A permission dimension is required");
export type WorkspacePathPermissionV1 = z.infer<typeof workspacePathPermissionSchema>;
export const workspacePathPermissionsSchema = z.array(workspacePathPermissionSchema).max(256)
  .refine(values => new Set(values.map(value => value.path)).size === values.length, "Duplicate permission paths");
export interface WorkspacePathPolicy {
  readonly readable_prefixes: readonly string[];
  readonly writable_prefixes: readonly string[];
  readonly protected_prefixes?: readonly string[] | undefined;
  readonly path_permissions?: readonly WorkspacePathPermissionV1[] | undefined;
}
export const workspaceOperationSchema = z.enum(["list", "stat", "search", "read", "write", "patch", "mkdir", "copy", "move", "trash", "restore", "import", "export"]);
const base = { schema_version: z.literal(1), root_id: opaque };
const path = { ...base, path: workspaceRelativePathSchema };
export const workspaceReadLocatorSchema = z.object({ root_id: base.root_id, path: path.path }).strict();
const sourceKind = z.enum(["file", "directory"]).default("file");
const text = z.string().max(262144).refine(value => value.isWellFormed() && new TextEncoder().encode(value).byteLength <= 262144);
const patchIndex = z.number().int().min(0).max(262144);
const patchEdits = z.array(z.object({ start: patchIndex, end: patchIndex, text }).strict()).min(1).max(128)
  .refine(edits => edits.every((edit, index) => edit.end >= edit.start && (!index || edit.start >= edits[index - 1]!.end)),
    "Patch edits must be ordered non-overlapping UTF-16 ranges in the original text");
export const workspaceCommandSchema = z.discriminatedUnion("operation", [
  z.object({ ...base, operation: z.literal("list"), path: prefix, cursor: z.string().max(128).nullable() }).strict(),
  z.object({ ...path, operation: z.literal("stat") }).strict(),
  z.object({ ...base, operation: z.literal("search"), path: prefix, query: z.string().max(256), max_entries: z.number().int().min(1).max(5000), max_results: z.number().int().min(1).max(200) }).strict(),
  z.object({ ...path, operation: z.literal("read"), offset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER), length: z.number().int().min(1).max(262144) }).strict(),
  z.object({ ...path, operation: z.literal("write"), text, expected_sha256: digest.nullable() }).strict(),
  z.object({ ...path, operation: z.literal("patch"), expected_sha256: digest, edits: patchEdits }).strict(),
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
  readable_prefixes: z.array(prefix).max(32), writable_prefixes: z.array(prefix).max(32),
  protected_prefixes: z.array(workspaceRelativePathSchema).max(32).optional(),
  path_permissions: workspacePathPermissionsSchema.optional(),
  operations: z.array(workspaceOperationSchema).min(1).max(13),
  expires_at: z.iso.datetime(), revision: z.number().int().nonnegative(),
  max_operations: z.number().int().min(1).max(1000), max_bytes: z.number().int().min(1).max(1073741824),
}).strict();
export type WorkspaceDirectoryGrantV1 = z.infer<typeof workspaceDirectoryGrantSchema>;
export function workspacePrefixContains(prefix: string, path: string): boolean {
  return prefix === "" || path === prefix || path.startsWith(`${prefix}/`);
}
const workspaceOutputDirectory = "onepix-output";

function workspacePublicationPathKey(path: string): string {
  // Case-insensitive filesystems may match either uppercase or lowercase equivalents.
  return path.toUpperCase().toLowerCase();
}

/** Media publication paths are reserved for every task owner, including older outputs. */
export function isWorkspaceManagedMediaPath(path: string): boolean {
  const [directory, owner, subdirectory] = workspacePublicationPathKey(path).split("/", 3);
  return directory === workspaceOutputDirectory && subdirectory === "media" && taskIdSchema.safeParse(owner).success;
}

function isWorkspaceManagedMediaAncestor(path: string): boolean {
  const [directory, owner, subdirectory] = workspacePublicationPathKey(path).split("/", 3);
  return path === "" || (directory === workspaceOutputDirectory && subdirectory === undefined &&
    (owner === undefined || taskIdSchema.safeParse(owner).success));
}

/** Ordinary output paths are writable by default and can have explicit path rules. */
export function workspaceGrantPathPolicy(owner: { readonly output_prefix: string; readonly writable_prefixes: readonly string[]; readonly source_read_revoked?: boolean | undefined; readonly path_permissions?: readonly WorkspacePathPermissionV1[] | undefined }, mode?: import("@onepix/domain").SessionPermission) {
  const readOnly = mode === "read-only";
  // Presets never widen the root, reverse a per-path denial or unlock managed media.
  // Auto review is an additional gate, independent of the original workspace grant.
  const writable_prefixes = readOnly ? [] : mode === "full-access" ? [""] :
    [...new Set([workspaceOutputDirectory, owner.output_prefix, ...owner.writable_prefixes])];
  const policy = { readable_prefixes: owner.source_read_revoked ? [] : [""], writable_prefixes,
    protected_prefixes: [],
    ...(owner.path_permissions ? { path_permissions: owner.path_permissions.map(rule => ({ ...rule })) } : {}) };
  if (readOnly) {
    for (const rule of policy.path_permissions ?? []) if (rule.write) rule.write = false;
  }
  return policy;
}
/** A rule overrides defaults and ancestors only for the dimension it declares. */
export function workspacePathAllows(policy: WorkspacePathPolicy, path: string, dimension: "read" | "write"): boolean {
  if (dimension === "write" && (isWorkspaceManagedMediaPath(path) || policy.protected_prefixes?.some(prefix => workspacePrefixContains(prefix, path)))) return false;
  const prefixes = dimension === "read" ? policy.readable_prefixes : policy.writable_prefixes;
  let allowed = prefixes.some(prefix => workspacePrefixContains(prefix, path));
  let specificity = -1;
  for (const rule of policy.path_permissions ?? []) {
    const value = rule[dimension];
    if (value !== undefined && rule.path.length > specificity && workspacePrefixContains(rule.path, path)) {
      allowed = value; specificity = rule.path.length;
    }
  }
  return allowed;
}
/** Traversal reveals only readable results; it never authorizes listing an unreadable ancestor. */
export function workspacePathCanTraverse(policy: WorkspacePathPolicy, path: string): boolean {
  if (workspacePathAllows(policy, path, "read")) return true;
  const candidates = [...policy.readable_prefixes, ...(policy.path_permissions ?? []).filter(rule => rule.read === true).map(rule => rule.path)];
  return candidates.some(candidate => workspacePrefixContains(path, candidate) && workspacePathAllows(policy, candidate, "read"));
}
/** Directory operations may not aggregate a descendant denied by a more specific rule. */
export function workspaceSubtreeAllows(policy: WorkspacePathPolicy, path: string, dimension: "read" | "write"): boolean {
  if (dimension === "write" && isWorkspaceManagedMediaAncestor(path)) return false;
  if (!workspacePathAllows(policy, path, dimension)) return false;
  const boundaries = [
    ...(policy.path_permissions ?? []).filter(rule => rule[dimension] !== undefined).map(rule => rule.path),
    ...(dimension === "write" ? policy.protected_prefixes ?? [] : []),
  ];
  return boundaries.every(boundary => !workspacePrefixContains(path, boundary) || workspacePathAllows(policy, boundary, dimension));
}
/** A parent edit resets that dimension for every descendant, including unloaded tree rows. */
export function updateWorkspacePathPermission(rules: readonly WorkspacePathPermissionV1[], path: string, dimension: "read" | "write", allowed: boolean): WorkspacePathPermissionV1[] {
  const parsed = workspacePathPermissionSchema.parse({ schema_version: 1, path, [dimension]: allowed });
  const next: WorkspacePathPermissionV1[] = [];
  for (const rule of workspacePathPermissionsSchema.parse(rules)) {
    if (!workspacePrefixContains(path, rule.path)) { next.push(rule); continue; }
    const retained = { ...rule }; delete retained[dimension];
    if (retained.read !== undefined || retained.write !== undefined) next.push(retained);
  }
  const same = next.find(rule => rule.path === path);
  if (same) same[dimension] = allowed; else next.push(parsed);
  return workspacePathPermissionsSchema.parse(next.sort((left, right) => left.path.localeCompare(right.path)));
}
export function workspaceGrantAllows(grant: WorkspaceDirectoryGrantV1, command: WorkspaceCommandV1, now: number): boolean {
  if (!Number.isFinite(now) || now >= Date.parse(grant.expires_at) || grant.root_id !== command.root_id || !grant.operations.includes(command.operation)) return false;
  const readable = (path: string) => workspacePathAllows(grant, path, "read");
  const writable = (path: string) => workspacePathAllows(grant, path, "write");
  const source = (dimension: "read" | "write") => "source_kind" in command && command.source_kind === "directory"
    ? workspaceSubtreeAllows(grant, command.path, dimension) : workspacePathAllows(grant, command.path, dimension);
  switch (command.operation) {
    case "list": case "stat": case "search": case "read": case "import": return readable(command.path);
    case "patch": return readable(command.path) && writable(command.path);
    case "copy": return source("read") && (command.source_kind === "directory" ? workspaceSubtreeAllows(grant, command.destination, "write") : writable(command.destination));
    case "move": return source("read") && source("write") && (command.source_kind === "directory" ? workspaceSubtreeAllows(grant, command.destination, "write") : writable(command.destination));
    case "trash": case "restore": return source("read") && source("write");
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

export const assetWorkspaceCommandSchema=z.discriminatedUnion("operation",[
 z.object({schema_version:z.literal(1),operation:z.literal("query"),query:assetCatalogQuerySchema}).strict(),
 z.object({schema_version:z.literal(1),operation:z.literal("adopt"),version:assetVersionRefSchema}).strict(),
 z.object({schema_version:z.literal(1),operation:z.literal("archive"),version:assetVersionRefSchema,expected_lifecycle_revision:z.number().int().safe().nonnegative()}).strict(),
 z.object({schema_version:z.literal(1),operation:z.literal("export"),version:assetVersionRefSchema}).strict(),
 z.object({schema_version:z.literal(1),operation:z.literal("import"),asset_id:assetVersionRefSchema.shape.asset_id,transfer:resourceRefSchema,entries:z.array(z.object({entry_id:assetVersionRefSchema.shape.asset_id,resource:resourceRefSchema}).strict()).min(1).max(128)}).strict(),
 z.object({schema_version:z.literal(1),operation:z.literal("register"),asset_id:assetVersionRefSchema.shape.asset_id,name:z.string().min(1).max(256),resource:resourceRefSchema}).strict(),
 z.object({schema_version:z.literal(1),operation:z.literal("promote"),version:assetVersionRefSchema,asset_id:assetVersionRefSchema.shape.asset_id}).strict(),
 z.object({schema_version:z.literal(1),operation:z.literal("copy"),version:assetVersionRefSchema,asset_id:assetVersionRefSchema.shape.asset_id,name:z.string().min(1).max(256).optional()}).strict(),
 z.object({schema_version:z.literal(1),operation:z.literal("edit"),version:assetVersionRefSchema,name:z.string().min(1).max(256).optional(),metadata:assetLibraryMetadataSchema.optional(),replacement:z.object({resource:resourceRefSchema}).strict().optional()}).strict().refine(value=>value.name!==undefined||value.metadata!==undefined||value.replacement!==undefined,"Asset edit requires a change"),
 z.object({schema_version:z.literal(1),operation:z.literal("restore"),version:assetVersionRefSchema,expected_lifecycle_revision:z.number().int().safe().nonnegative()}).strict(),
 z.object({schema_version:z.literal(1),operation:z.literal("impact"),version:assetVersionRefSchema}).strict(),
]);
export type AssetWorkspaceCommandV1=z.infer<typeof assetWorkspaceCommandSchema>;
export const assetWorkspaceAdmissionSchema=z.object({schema_version:z.literal(1),preflight_only:z.literal(true).optional(),task_session_id:taskSessionIdSchema,task_id:taskIdSchema,action_id:z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/u),action_digest:digest,request_digest:digest,work:z.object({id:z.string().min(1).max(128),revision:z.number().int().safe().nonnegative(),digest}).strict(),target_scope:resourceScopeSchema,target_root:assetRootBindingSchema,source_scopes:z.array(resourceScopeSchema).max(32),source_versions:creationAssetReferencesSchema.optional(),source_root:assetRootBindingSchema.optional(),owner_digest:digest,grant_revision:z.number().int().safe().nonnegative()}).strict();
export type AssetWorkspaceAdmissionV1=z.infer<typeof assetWorkspaceAdmissionSchema>;
