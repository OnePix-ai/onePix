import { z } from "zod";
import { creationStageSchema } from "./creation-policy.js";
import { isoDateTimeSchema } from "./ids.js";
import { resourceRefSchema, sha256Schema } from "./media-ref.js";
import { projectIdSchema } from "./project-workspace.js";

export const RESOURCE_PAGE_SIZE = 64;
const revision = z.number().int().safe().nonnegative();
const encoder = new TextEncoder();
const text = (bytes: number, minimum = 0) => z.string().min(minimum).max(bytes)
  .refine((value) => encoder.encode(value).byteLength <= bytes, "Text exceeds UTF-8 byte limit");
const boundedOutput = (value: unknown) => encoder.encode(JSON.stringify(value)).byteLength <= 262_144;
const unique = <T extends z.ZodType>(item: T, maximum: number) => z.array(item).max(maximum)
  .refine((values) => new Set(values.map((value) => JSON.stringify(value))).size === values.length, "Duplicate entry");

export const resourceIdSchema = z.string().regex(/^[a-z][a-z0-9._-]{0,127}$/u);
export const resourceKindSchema = z.enum(["style", "knowledge", "memory", "skill"]);
export const resourceScopeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("global") }).strict(),
  z.object({ kind: z.literal("project"), project_id: projectIdSchema }).strict(),
]);
export const resourceIdentitySchema = z.object({ id: resourceIdSchema, kind: resourceKindSchema, scope: resourceScopeSchema }).strict();
export const resourceRevisionRefSchema = resourceIdentitySchema.extend({ revision, digest: sha256Schema }).strict();
export type ResourceScope = z.infer<typeof resourceScopeSchema>;
export type ResourceIdentity = z.infer<typeof resourceIdentitySchema>;
export type ResourceRevisionRef = z.infer<typeof resourceRevisionRefSchema>;

export function sameResourceScope(a: ResourceScope, b: ResourceScope): boolean {
  return a.kind === b.kind && (a.kind === "global" || (b.kind === "project" && a.project_id === b.project_id));
}
export function sameResourceIdentity(a: ResourceIdentity, b: ResourceIdentity): boolean {
  return a.id === b.id && a.kind === b.kind && sameResourceScope(a.scope, b.scope);
}
const sameRef = (a: ResourceRevisionRef, b: ResourceRevisionRef) => sameResourceIdentity(a, b) && a.revision === b.revision && a.digest === b.digest;
const targetAllowed = (scope: ResourceScope, target: ResourceScope) => target.kind === "global" || sameResourceScope(scope, target);

export const resourceApplicabilitySchema = z.object({
  stages: unique(creationStageSchema, creationStageSchema.options.length),
  tags: unique(text(128, 1), 16), languages: unique(text(64, 1), 16), condition: text(2_048),
}).strict();
export const resourceMutableFieldsSchema = z.object({ name: text(256, 1), summary: text(2_048), applicability: resourceApplicabilitySchema }).strict();
export const resourceRevisionMetadataSchema = resourceMutableFieldsSchema.extend({
  schema_version: z.literal(1), ref: resourceRevisionRefSchema,
  origin: z.enum(["system", "user", "agent"]), derived_from: resourceRevisionRefSchema.optional(),
  dependencies: unique(resourceRevisionRefSchema, 64), created_at: isoDateTimeSchema, updated_at: isoDateTimeSchema,
  style_type: z.enum(["layout", "brand", "art", "camera", "preset"]).optional(),
}).strict().superRefine((value, ctx) => {
  if (value.style_type && value.ref.kind !== "style") ctx.addIssue({ code: "custom", path: ["style_type"], message: "Style classification requires a style owner" });
  if (Date.parse(value.updated_at) < Date.parse(value.created_at)) ctx.addIssue({ code: "custom", path: ["updated_at"], message: "Update precedes creation" });
  if (value.derived_from && value.ref.id === value.derived_from.id) ctx.addIssue({ code: "custom", path: ["derived_from"], message: "Derived content requires a new resource ID" });
});
export type ResourceRevisionMetadata = z.infer<typeof resourceRevisionMetadataSchema>;

export const resourceDefaultSlotSchema = z.object({ scope: resourceScopeSchema, kind: resourceKindSchema, purpose: resourceIdSchema }).strict();
export const resourceDefaultBindingSchema = resourceDefaultSlotSchema.extend({
  schema_version: z.literal(1), revision, target: resourceRevisionRefSchema.nullable(), updated_at: isoDateTimeSchema,
}).strict().superRefine((value, ctx) => {
  if (value.target && (value.target.kind !== value.kind || !targetAllowed(value.scope, value.target.scope))) {
    ctx.addIssue({ code: "custom", path: ["target"], message: "Default target kind or scope is incompatible" });
  }
});
export type ResourceDefaultSlot = z.infer<typeof resourceDefaultSlotSchema>;
export type ResourceDefaultBinding = z.infer<typeof resourceDefaultBindingSchema>;
const defaults = unique(resourceDefaultBindingSchema, 64).superRefine((values, ctx) => {
  const keys = values.map((value) => JSON.stringify([value.scope, value.kind, value.purpose]));
  if (new Set(keys).size !== keys.length) ctx.addIssue({ code: "custom", message: "Default slots must be unique" });
});

export const resourceValidationStateSchema = z.enum(["unverified", "pending", "passed", "failed"]);
export const resourceProjectionStateSchema = z.enum(["not_required", "pending", "ready", "failed"]);
export const resourceAvailabilitySchema = z.object({
  lifecycle: z.enum(["live", "trashed"]), requested_enabled: z.boolean(), effective_ref: resourceRevisionRefSchema.nullable(),
  validation: z.object({ state: resourceValidationStateSchema, ref: resourceRevisionRefSchema, issues: z.array(text(512, 1)).max(32) }).strict(),
  projection: z.object({ state: resourceProjectionStateSchema, ref: resourceRevisionRefSchema, issues: z.array(text(512, 1)).max(32), manifest_ref: resourceRefSchema.optional() }).strict(),
}).strict().superRefine((value, ctx) => {
  if (value.effective_ref && (!value.requested_enabled || value.lifecycle === "trashed")) ctx.addIssue({ code: "custom", path: ["effective_ref"], message: "Disabled or trashed resource cannot be effective" });
  if (value.effective_ref && sameRef(value.effective_ref, value.validation.ref) && value.validation.state !== "passed") ctx.addIssue({ code: "custom", path: ["effective_ref"], message: "The current validation candidate is not effective before passing" });
  if (value.effective_ref && sameRef(value.effective_ref, value.projection.ref) && value.projection.state !== "ready" && value.projection.state !== "not_required") ctx.addIssue({ code: "custom", path: ["effective_ref"], message: "The effective version requires its projection to be ready or unnecessary" });
  if (value.validation.state === "passed" && value.validation.issues.length) ctx.addIssue({ code: "custom", path: ["validation"], message: "Passed validation cannot contain failures" });
  if ((value.projection.state === "ready" || value.projection.state === "not_required") && value.projection.issues.length) ctx.addIssue({ code: "custom", path: ["projection"], message: "Successful projection cannot contain failures" });
  if (value.projection.manifest_ref && value.projection.state !== "ready") ctx.addIssue({ code: "custom", path: ["projection", "manifest_ref"], message: "Only a ready projection may expose its derived manifest" });
});
export type ResourceAvailability = z.infer<typeof resourceAvailabilitySchema>;

function checkStateRefs(value: { ref: ResourceRevisionRef; status: ResourceAvailability }, ctx: z.RefinementCtx): void {
  for (const [field, ref] of [["effective_ref", value.status.effective_ref], ["validation", value.status.validation.ref], ["projection", value.status.projection.ref]] as const) {
    if (ref && (!sameResourceIdentity(ref, value.ref) || ref.revision > value.ref.revision || (ref.revision === value.ref.revision && ref.digest !== value.ref.digest))) ctx.addIssue({ code: "custom", path: ["status", field], message: "Status must reference an exact saved revision of this identity" });
  }
}
export const resourceStateSchema = z.object({ ref: resourceRevisionRefSchema, state_revision: revision, status: resourceAvailabilitySchema }).strict().superRefine(checkStateRefs);
export type ResourceState = z.infer<typeof resourceStateSchema>;

export const resourceActionSchema = z.enum(["create", "update", "clone", "trash", "restore", "validate", "set_enabled", "set_default", "rebuild_projection"]);
export const resourceOperationSchema = z.enum(["read", "history", "preview", "clone", "update", "trash", "restore", "validate", "set_enabled", "set_default", "rebuild_projection"]);
export const resourceErrorCodeSchema = z.enum([
  "protected_resource", "scope_denied", "revision_conflict", "validation_failed", "dependency_conflict", "not_found",
  "operation_conflict", "cursor_invalid", "cursor_expired", "recovery_required", "unsupported_capability",
]);
const protectedMutations = new Set(["update", "trash", "restore", "set_enabled"]);
export const resourceDescriptorSchema = resourceRevisionMetadataSchema.safeExtend({
  state_revision: revision, status: resourceAvailabilitySchema, default_bindings: defaults,
  system_protected: z.boolean(), allowed_operations: unique(resourceOperationSchema, resourceOperationSchema.options.length),
  restrictions: z.array(z.object({ operation: resourceOperationSchema, code: resourceErrorCodeSchema, message: text(512, 1) }).strict()).max(resourceOperationSchema.options.length),
}).superRefine((value, ctx) => {
  checkStateRefs(value, ctx);
  if (value.system_protected && value.allowed_operations.some((op) => protectedMutations.has(op))) ctx.addIssue({ code: "custom", path: ["allowed_operations"], message: "Protected resource cannot advertise content mutations" });
  const denied = value.restrictions.map((entry) => entry.operation);
  if (new Set(denied).size !== denied.length || denied.some((op) => value.allowed_operations.includes(op))) ctx.addIssue({ code: "custom", path: ["restrictions"], message: "Restrictions must be unique and disjoint from allowed operations" });
  if (denied.length + value.allowed_operations.length !== resourceOperationSchema.options.length) ctx.addIssue({ code: "custom", path: ["restrictions"], message: "Every denied operation requires an actionable reason" });
  if (value.default_bindings.some((binding) => !binding.target || !sameResourceIdentity(binding.target, value.ref))) ctx.addIssue({ code: "custom", path: ["default_bindings"], message: "Descriptor defaults must reference this resource" });
});
export type ResourceDescriptor = z.infer<typeof resourceDescriptorSchema>;

export const resourceCatalogCursorSchema = z.object({ schema_version: z.literal(1), scope: resourceScopeSchema, query_digest: sha256Schema, system_inventory_digest: sha256Schema, catalog_revision: revision, offset: revision }).strict();
export const resourceCatalogPageSchema = z.object({
  schema_version: z.literal(1), scope: resourceScopeSchema, query_digest: sha256Schema, system_inventory_digest: sha256Schema, catalog_revision: revision,
  offset: revision, total_count: revision, items: z.array(resourceDescriptorSchema).max(RESOURCE_PAGE_SIZE), next_cursor: resourceCatalogCursorSchema.optional(),
}).strict().superRefine((value, ctx) => {
  const end = value.offset + value.items.length;
  const next = value.next_cursor;
  if (!Number.isSafeInteger(end) || end > value.total_count || (end < value.total_count && (!next || value.items.length === 0)) || (end === value.total_count && next)) ctx.addIssue({ code: "custom", message: "Page must truthfully expose remaining items" });
  if (next && (next.offset !== end || next.catalog_revision !== value.catalog_revision || next.system_inventory_digest !== value.system_inventory_digest || next.query_digest !== value.query_digest || !sameResourceScope(next.scope, value.scope))) ctx.addIssue({ code: "custom", path: ["next_cursor"], message: "Cursor does not match this snapshot and next offset" });
  if (value.items.some((item) => !targetAllowed(value.scope, item.ref.scope))) ctx.addIssue({ code: "custom", path: ["items"], message: "Catalog item outside requested scope" });
}).refine(boundedOutput, "Catalog page exceeds byte budget");
export type ResourceCatalogCursor = z.infer<typeof resourceCatalogCursorSchema>;
export type ResourceCatalogPage = z.infer<typeof resourceCatalogPageSchema>;

export const resourceOperationIdSchema = z.string().regex(/^resource_operation_[a-z0-9_-]{1,96}$/u);
const commitFields = {
  catalog_revision: revision, operation_id: resourceOperationIdSchema, action: resourceActionSchema,
  resource_ref: resourceRevisionRefSchema.optional(), default_bindings: defaults, committed_at: isoDateTimeSchema,
};
export const resourceCommitReceiptSchema = z.object({
  schema_version: z.literal(1), ...commitFields, command_digest: sha256Schema, state_revision: revision.optional(),
  result: z.union([
    z.object({ saved: z.literal(true) }).strict(),
    z.object({ saved: z.literal(true), live: z.boolean(), validation: resourceValidationStateSchema, projection: resourceProjectionStateSchema, enabled: z.boolean() }).strict(),
  ]),
}).strict().superRefine((value, ctx) => {
  if (value.action !== "set_default" && (!value.resource_ref || value.state_revision === undefined)) ctx.addIssue({ code: "custom", message: "Resource commit requires exact resulting resource and state revisions" });
  if (value.action === "set_default" && (value.default_bindings.length === 0 || value.resource_ref !== undefined || value.state_revision !== undefined)) ctx.addIssue({ code: "custom", path: ["default_bindings"], message: "Default-only commit requires bindings without a primary resource" });
  if ((value.action === "set_default") === ("live" in value.result)) ctx.addIssue({ code: "custom", path: ["result"], message: "Only resource commits report resource state" });
  if ("live" in value.result && ((value.action === "trash" && value.result.live) || (!value.result.live && value.result.enabled))) ctx.addIssue({ code: "custom", path: ["result"], message: "Trash cannot report a live or enabled result" });
  if ("live" in value.result && ["create", "clone", "restore"].includes(value.action) && !value.result.live) ctx.addIssue({ code: "custom", path: ["result", "live"], message: "Creation or restoration must report live content" });
}).refine(boundedOutput, "Receipt exceeds byte budget");
export type ResourceCommitReceipt = z.infer<typeof resourceCommitReceiptSchema>;

export const resourceCatalogChangeSchema = z.object(commitFields).strict().superRefine((value, ctx) => {
  if (value.action === "set_default") {
    if (value.resource_ref || value.default_bindings.length === 0) ctx.addIssue({ code: "custom", message: "Default change requires bindings without a primary resource" });
  } else if (!value.resource_ref) ctx.addIssue({ code: "custom", path: ["resource_ref"], message: "Resource change requires its primary resource" });
});
export const resourceChangesCursorSchema = z.object({ schema_version: z.literal(1), scope: resourceScopeSchema, system_inventory_digest: sha256Schema, after_revision: revision, catalog_revision: revision }).strict();
export const resourceChangesPageSchema = z.object({
  schema_version: z.literal(1), scope: resourceScopeSchema, system_inventory_digest: sha256Schema, after_revision: revision, through_revision: revision, catalog_revision: revision,
  items: z.array(resourceCatalogChangeSchema).max(RESOURCE_PAGE_SIZE), next_cursor: resourceChangesCursorSchema.optional(),
}).strict().superRefine((value, ctx) => {
  let previous = value.after_revision;
  for (const item of value.items) {
    if (item.catalog_revision <= previous || item.catalog_revision > value.through_revision) ctx.addIssue({ code: "custom", path: ["items"], message: "Changes must be ordered within the scanned interval" });
    previous = item.catalog_revision;
    if ((item.resource_ref && !targetAllowed(value.scope, item.resource_ref.scope)) || item.default_bindings.some((binding) => !targetAllowed(value.scope, binding.scope))) ctx.addIssue({ code: "custom", path: ["items"], message: "Change outside requested scope" });
  }
  if (value.through_revision < value.after_revision || value.through_revision > value.catalog_revision) ctx.addIssue({ code: "custom", path: ["through_revision"], message: "Invalid scanned interval" });
  const next = value.next_cursor;
  if ((value.through_revision < value.catalog_revision) !== Boolean(next)) ctx.addIssue({ code: "custom", path: ["next_cursor"], message: "Continuation required exactly when snapshot has unscanned commits" });
  if (next && (value.through_revision === value.after_revision || next.after_revision !== value.through_revision || next.catalog_revision !== value.catalog_revision || next.system_inventory_digest !== value.system_inventory_digest || !sameResourceScope(next.scope, value.scope))) ctx.addIssue({ code: "custom", path: ["next_cursor"], message: "Change cursor must make progress in this snapshot" });
}).refine(boundedOutput, "Change page exceeds byte budget");
export type ResourceChangesCursor = z.infer<typeof resourceChangesCursorSchema>;
export type ResourceChangesPage = z.infer<typeof resourceChangesPageSchema>;
export type ResourceErrorCode = z.infer<typeof resourceErrorCodeSchema>;

/** Digest equality additionally pins the exact immutable bytes, not just the version. */
export const sameResourceRevision = sameRef;
