import {
  resourceActionSchema,
  resourceCatalogCursorSchema,
  resourceDefaultBindingSchema,
  resourceDefaultSlotSchema,
  resourceIdentitySchema,
  resourceMutableFieldsSchema,
  resourceRevisionMetadataSchema,
  resourceRevisionRefSchema,
  resourceStateSchema,
  sameResourceIdentity,
  sameResourceRevision,
  type ResourceAvailability,
  type ResourceCatalogPage,
  type ResourceChangesCursor,
  type ResourceChangesPage,
  type ResourceCommitReceipt,
  type ResourceDefaultBinding,
  type ResourceDefaultSlot,
  type ResourceErrorCode,
  type ResourceIdentity,
  type ResourceRevisionMetadata,
  type ResourceRevisionRef,
  type ResourceScope,
} from "@onepix/domain";
import { z } from "zod";

const revision = z.number().int().safe().nonnegative();
const reason = z.string().min(1).max(2_048).refine((value) => new TextEncoder().encode(value).byteLength <= 2_048);
const intentFields = { schema_version: z.literal(1), identity: resourceIdentitySchema, reason };
const mutableIntentFields = { ...intentFields, fields: resourceMutableFieldsSchema };
const lifecycleFields = { ...intentFields, expected_revision: revision, expected_state_revision: revision };

export const resourceDefaultChangeSchema = z.object({
  slot: resourceDefaultSlotSchema, expected_revision: revision.nullable(), target: resourceRevisionRefSchema.nullable(),
}).strict().superRefine((value, ctx) => {
  const parsed = resourceDefaultBindingSchema.safeParse({ ...value.slot, schema_version: 1, revision: value.expected_revision ?? 0, target: value.target, updated_at: "2000-01-01T00:00:00Z" });
  if (!parsed.success) ctx.addIssue({ code: "custom", path: ["target"], message: "Default target kind or scope is incompatible" });
});
const dependentDefaults = z.array(resourceDefaultChangeSchema).max(64).refine((values) => {
  const keys = values.map((value) => JSON.stringify(value.slot));
  return new Set(keys).size === values.length;
}, "A default slot may be changed once per commit");

export const resourceLifecycleIntentSchema = z.discriminatedUnion("action", [
  z.object({ ...lifecycleFields, action: z.literal("trash"), default_changes: dependentDefaults.optional() }).strict(),
  z.object({ ...lifecycleFields, action: z.literal("restore") }).strict(),
  z.object({ ...lifecycleFields, action: z.literal("validate"), trial_id: z.string().min(1).max(128).regex(/^trial_[a-zA-Z0-9_-]+$/u).optional() }).strict(),
  z.object({ ...lifecycleFields, action: z.literal("rebuild_projection") }).strict(),
  z.object({ ...lifecycleFields, action: z.literal("set_enabled"), enabled: z.boolean() }).strict(),
  z.object({ ...intentFields, action: z.literal("clone"), source: resourceRevisionRefSchema }).strict().superRefine((value, ctx) => {
    if (value.source.id === value.identity.id || value.source.kind !== value.identity.kind) ctx.addIssue({ code: "custom", path: ["identity"], message: "Clone requires a new resource ID of the same kind" });
  }),
  z.object({ schema_version: z.literal(1), action: z.literal("set_default"), change: resourceDefaultChangeSchema, reason }).strict(),
]);
export type ResourceLifecycleIntent = z.infer<typeof resourceLifecycleIntentSchema>;
export type ResourceDefaultChange = z.infer<typeof resourceDefaultChangeSchema>;

/** Owners supply their concrete body codec; no untyped content field crosses this port. */
export function createResourceOwnerSchemas<S extends z.ZodType>(body: S) {
  const content = z.object({ metadata: resourceRevisionMetadataSchema, body }).strict();
  const state = resourceStateSchema;
  const primary = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("content"), expected_revision: revision.nullable(), expected_state_revision: revision.nullable(), content, state }).strict(),
    z.object({ kind: z.literal("state"), expected_revision: revision, expected_state_revision: revision, state }).strict(),
  ]).superRefine((value, ctx) => {
    const expectedNext = value.expected_state_revision === null ? 0 : value.expected_state_revision + 1;
    if (!Number.isSafeInteger(expectedNext) || value.state.state_revision !== expectedNext) ctx.addIssue({ code: "custom", path: ["state", "state_revision"], message: "State CAS must advance exactly once" });
    if (value.kind === "content") {
      const nextRevision = value.expected_revision === null ? 0 : value.expected_revision + 1;
      if (!Number.isSafeInteger(nextRevision) || value.content.metadata.ref.revision !== nextRevision || !sameResourceRevision(value.content.metadata.ref, value.state.ref)) ctx.addIssue({ code: "custom", path: ["content"], message: "Content CAS and state must name the same next exact revision" });
      if ((value.expected_revision === null) !== (value.expected_state_revision === null)) ctx.addIssue({ code: "custom", message: "Creation requires both content and state to be absent" });
    } else if (value.state.ref.revision !== value.expected_revision) ctx.addIssue({ code: "custom", path: ["state", "ref"], message: "Projection/lifecycle updates preserve content revision" });
  });
  return {
    create: z.object({ ...mutableIntentFields, action: z.literal("create"), body }).strict(),
    update: z.object({ ...mutableIntentFields, action: z.literal("update"), expected_revision: revision, expected_state_revision: revision.optional(), body }).strict(),
    revision: content,
    commit: z.object({ schema_version: z.literal(1), action: resourceActionSchema, primary: primary.optional(), default_changes: dependentDefaults }).strict().superRefine((value, ctx) => {
      if (!value.primary && value.default_changes.length === 0) ctx.addIssue({ code: "custom", message: "Commit requires resource or default changes" });
      if ((value.action === "set_default") !== (value.primary === undefined)) ctx.addIssue({ code: "custom", path: ["primary"], message: "Only default commits omit a primary resource" });
      if (value.primary) {
        const creates = value.action === "create" || value.action === "clone";
        const changesContent = creates || value.action === "update";
        if (changesContent !== (value.primary.kind === "content") || creates !== (value.primary.expected_revision === null)) ctx.addIssue({ code: "custom", path: ["primary"], message: "Action must match the content/state mutation and creation CAS" });
        if ((value.action === "trash" && value.primary.state.status.lifecycle !== "trashed") || ((creates || value.action === "restore") && value.primary.state.status.lifecycle !== "live")) ctx.addIssue({ code: "custom", path: ["primary", "state"], message: "Lifecycle action must publish its named state" });
      }
    }),
  };
}

export interface ResourceOwnedRevision<T> {
  readonly metadata: ResourceRevisionMetadata;
  readonly body: T;
}
export interface ResourceOwnedState {
  readonly ref: ResourceRevisionRef;
  readonly state_revision: number;
  readonly status: ResourceAvailability;
}
export interface ResourceOwnedCurrent<T> {
  readonly content: ResourceOwnedRevision<T>;
  readonly state: ResourceOwnedState;
}
/** Historical evidence for one exact version; it does not grant current eligibility. */
export interface ResourceOwnedVersion<T> {
  readonly content: ResourceOwnedRevision<T>;
  readonly recorded_state: ResourceOwnedState;
}
export type ResourcePrimaryCommit<T> =
  | { readonly kind: "content"; readonly expected_revision: number | null; readonly expected_state_revision: number | null; readonly content: ResourceOwnedRevision<T>; readonly state: ResourceOwnedState }
  | { readonly kind: "state"; readonly expected_revision: number; readonly expected_state_revision: number; readonly state: ResourceOwnedState };
export interface ResourceOwnerCommit<T> {
  readonly schema_version: 1;
  readonly action: z.infer<typeof resourceActionSchema>;
  readonly primary?: ResourcePrimaryCommit<T> | undefined;
  readonly default_changes: readonly ResourceDefaultChange[];
}

/** Trusted host values are separate from model intent and must never be populated from it. */
export interface ResourceAccessContext {
  readonly actor: "user" | "agent" | "system";
  readonly task_scope: ResourceScope;
  readonly allow_global: boolean;
  /** Independent trusted publication grant; global reads never imply agent writes. */
  readonly allow_global_write?: boolean | undefined;
}
export interface ResourceCommitContext extends ResourceAccessContext {
  readonly operation_id: string;
  readonly command_digest: string;
  readonly timestamp: string;
}
export interface ResourceFailure {
  readonly code: ResourceErrorCode;
  readonly message: string;
  readonly conflicts: readonly ResourceIdentity[];
  readonly default_conflicts: readonly ResourceDefaultSlot[];
}
export type ResourceResult<T> = { readonly status: "ok"; readonly value: T } | { readonly status: "error"; readonly error: ResourceFailure };
export type ResourceReceiptLookup =
  | { readonly status: "absent" }
  | { readonly status: "committed"; readonly receipt: ResourceCommitReceipt }
  | { readonly status: "pending"; readonly operation_id: string }
  | { readonly status: "conflict" };

export const resourceHistoryCursorSchema = z.object({
  schema_version: z.literal(1), identity: resourceIdentitySchema, head_revision: revision, offset: revision,
}).strict();
export type ResourceHistoryCursor = z.infer<typeof resourceHistoryCursorSchema>;
export const resourceHistoryPageSchema = z.object({
  schema_version: z.literal(1), identity: resourceIdentitySchema, head_revision: revision,
  offset: revision, total_count: revision, items: z.array(resourceRevisionRefSchema).max(64), next_cursor: resourceHistoryCursorSchema.optional(),
}).strict().superRefine((value, ctx) => {
  const end = value.offset + value.items.length;
  const next = value.next_cursor;
  if (!Number.isSafeInteger(end) || end > value.total_count || (end < value.total_count && (!next || value.items.length === 0)) || (end === value.total_count && next)) ctx.addIssue({ code: "custom", message: "History must expose truthful continuation" });
  if (next && (next.offset !== end || next.head_revision !== value.head_revision || !sameResourceIdentity(next.identity, value.identity))) ctx.addIssue({ code: "custom", path: ["next_cursor"], message: "History cursor must bind this identity and head" });
  let previous = -1;
  for (const ref of value.items) {
    if (!sameResourceIdentity(ref, value.identity) || ref.revision <= previous || ref.revision > value.head_revision) ctx.addIssue({ code: "custom", path: ["items"], message: "History refs must be ordered exact versions of this identity" });
    previous = ref.revision;
  }
});
export type ResourceHistoryPage = z.infer<typeof resourceHistoryPageSchema>;
export const resourceCatalogQuerySchema = z.object({
  scope: resourceCatalogCursorSchema.shape.scope,
  kinds: z.array(resourceIdentitySchema.shape.kind).max(4),
  query: z.string().max(2_048), lifecycle: z.enum(["live", "trashed", "all"]),
  enabled: z.boolean().optional(), defaults_only: z.boolean(), limit: z.number().int().min(1).max(64),
  style_type: z.enum(["layout", "brand", "art", "camera", "preset"]).optional(),
  knowledge_subtype: z.enum(["collection", "document"]).optional(),
  knowledge_collection: resourceIdentitySchema.extend({ kind: z.literal("knowledge") }).strict().optional(),
  origin: resourceRevisionMetadataSchema.shape.origin.optional(),
  updated_after: resourceRevisionMetadataSchema.shape.updated_at.optional(),
  cursor: resourceCatalogCursorSchema.optional(),
}).strict();
export type ResourceCatalogQuery = z.infer<typeof resourceCatalogQuerySchema>;

export interface ResourceCatalogPort {
  list(context: ResourceAccessContext, query: ResourceCatalogQuery): Promise<ResourceResult<ResourceCatalogPage>>;
  changes(context: ResourceAccessContext, request: { readonly scope: ResourceScope; readonly after_revision: number; readonly limit: number; readonly cursor?: ResourceChangesCursor | undefined }): Promise<ResourceResult<ResourceChangesPage>>;
  getDefault(context: ResourceAccessContext, slot: ResourceDefaultSlot): Promise<ResourceResult<ResourceDefaultBinding | undefined>>;
}
export interface ResourceOwnerRepository<T> {
  get(context: ResourceAccessContext, identity: ResourceIdentity): Promise<ResourceResult<ResourceOwnedCurrent<T> | undefined>>;
  readRevision(context: ResourceAccessContext, ref: ResourceRevisionRef): Promise<ResourceResult<ResourceOwnedRevision<T> | undefined>>;
  /** Latest committed state of this exact version, including its original preview reference. */
  readVersion(context: ResourceAccessContext, ref: ResourceRevisionRef): Promise<ResourceResult<ResourceOwnedVersion<T> | undefined>>;
  /** Latest exact revision with current validation/projection readiness, independent of enablement. */
  findUsableRevision(context: ResourceAccessContext, identity: ResourceIdentity, expectedStateRevision: number): Promise<ResourceResult<ResourceRevisionRef | undefined>>;
  history(context: ResourceAccessContext, identity: ResourceIdentity, request: { readonly limit: number; readonly cursor?: ResourceHistoryCursor | undefined }): Promise<ResourceResult<ResourceHistoryPage>>;
  /** Recover/fence pending publication before reads; return only the durable, exact receipt. */
  commit(context: ResourceCommitContext, command: ResourceOwnerCommit<T>): Promise<ResourceResult<ResourceCommitReceipt>>;
  lookupOperation(context: ResourceAccessContext, operationId: string, commandDigest: string): Promise<ResourceReceiptLookup>;
  recover(context: ResourceAccessContext): Promise<ResourceResult<{ readonly catalog_revision: number }>>;
}
