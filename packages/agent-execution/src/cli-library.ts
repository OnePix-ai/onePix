import { z } from "zod";
import {
  materialNameSchema, materialOperationIdSchema, materialQuerySchema, materialTextSchema,
  resourceHistoryCursorSchema,
} from "@onepix/application";
import {
  assetVersionRefSchema, resourceCatalogCursorSchema, resourceChangesCursorSchema, resourceDefaultBindingSchema,
  resourceDescriptorSchema, resourceIdSchema, resourceMutableFieldsSchema, resourceOperationIdSchema,
  resourceRevisionRefSchema, resourceScopeSchema, sameResourceScope, type ResourceScope,
} from "@onepix/domain";
import {
  settingsResourceActionSchema, settingsSkillBodySchema, settingsSkillPathSchema, type SettingsResourceAction, type MaterialActionV1,
} from "@onepix/contracts";

const base = { schema_version: z.literal(1), scope: resourceScopeSchema };
const revision = z.number().int().safe().nonnegative();
export const libraryConflictCurrent = z.union([
  z.strictObject({ ref: resourceRevisionRefSchema, state_revision: revision }),
  z.strictObject({ version: assetVersionRefSchema.nullable() }),
  z.strictObject({ binding: resourceDefaultBindingSchema.nullable() }),
]);
const operationId = resourceOperationIdSchema.refine(id => !id.startsWith("resource_operation_settle_"));
const mutation = { ...base, operation_id: operationId };
const state = { ...mutation, id: resourceIdSchema, expected_revision: revision, expected_state_revision: revision };
const save = { ...mutation, id: resourceIdSchema, expected_revision: revision.nullable(), fields: resourceMutableFieldsSchema };
const range = { offset: revision.default(0), limit: z.number().int().min(4).max(65536).default(65536) };
const filter = {
  ...base, query: z.string().max(2048).default(""), lifecycle: z.enum(["live", "trashed", "all"]).default("live"),
  origin: resourceDescriptorSchema.shape.origin.optional(), updated_after: resourceDescriptorSchema.shape.updated_at.optional(),
  cursor: resourceCatalogCursorSchema.optional(),
};
const path = z.string().min(1).max(4096).regex(/^(?:\/|[a-zA-Z]:[\\/]|\\\\)/u).refine(p => !p.includes("\0"));
const skill = resourceRevisionRefSchema.extend({ kind: z.literal("skill") });
const collection = resourceRevisionRefSchema.extend({ kind: z.literal("knowledge") });
const material = { ...base, operation_id: materialOperationIdSchema };
const assetFilter = materialQuerySchema.extend({
  query: materialQuerySchema.shape.query.default(""),
  kind: materialQuerySchema.shape.kind.default("all"),
  source: materialQuerySchema.shape.source.default("all"),
  page_size: materialQuerySchema.shape.page_size.default(32),
});
const metadata = { name: materialNameSchema, description: z.string().max(4096) };
const assetVersion = { ...base, version: assetVersionRefSchema };
const matchScope = (v: { scope: ResourceScope; version: { scope: ResourceScope } }) => sameResourceScope(v.scope, v.version.scope);
const matchCollection = (v: { scope: ResourceScope; collection_ref: { scope: ResourceScope } }) => sameResourceScope(v.scope, v.collection_ref.scope);

// Keep CLI choices narrow. The host attaches all identities, import handles and
// actor authority. Never accept an opaque settings/utility event from a caller.
type Scoped = { scope: ResourceScope };
export type CliLibraryInput =
  | { library: "scopes" }
  | (Scoped & { library: "operation"; resource_kind: "knowledge" | "skill"; operation_id: string })
  | (Scoped & { library: "settings"; action: SettingsResourceAction; operation_id?: string })
  | (Scoped & { library: "material"; action: Exclude<MaterialActionV1, { kind: "import" }> })
  | (Scoped & { library: "asset-file"; path: string; name: string; description: string; operation_id: string; version?: z.infer<typeof assetVersionRefSchema> })
  | (Scoped & { library: "preview" | "read-file"; version: z.infer<typeof assetVersionRefSchema>; entry_id?: string; offset: number; limit: number })
  | (Scoped & { library: "knowledge-import"; path: string; operation_id: string; collection_ref: z.infer<typeof collection> })
  | (Scoped & { library: "skill-import"; path: string; operation_id: string })
  | (Scoped & { library: "skill-export"; path: string; ref: z.infer<typeof skill> });

function command<T extends z.ZodType>(schema: T, build: (input: z.output<T>) => CliLibraryInput): z.ZodType<CliLibraryInput> {
  return schema.transform(build);
}

function settings<T extends z.ZodType<Scoped>>(
  schema: T, build: (input: z.output<T>) => SettingsResourceAction,
): z.ZodType<CliLibraryInput> {
  return schema.transform((input, ctx): CliLibraryInput => {
    const parsed = settingsResourceActionSchema.safeParse(build(input));
    if (!parsed.success) {
      ctx.addIssue({ code: "custom", message: "Invalid library action" });
      return z.NEVER;
    }
    return { library: "settings", scope: input.scope, action: parsed.data,
      ...("operation_id" in input && typeof input.operation_id === "string" ? { operation_id: input.operation_id } : {}) };
  });
}

function resourceCommands<K extends "knowledge" | "skill">(kind: K) {
  const ref = resourceRevisionRefSchema.extend({ kind: z.literal(kind) });
  const identity = (scope: ResourceScope, id: string) => ({ scope, id, kind });
  const lifecycle = (action: "trash" | "restore" | "validate" | "rebuild_projection") =>
    settings(z.strictObject(state), ({ id, expected_revision, expected_state_revision }) =>
      ({ kind: "lifecycle", action, resource_kind: kind, id, expected_revision, expected_state_revision }));
  return {
    operation: command(z.strictObject(mutation), ({ scope, operation_id }) =>
      ({ library: "operation", scope, resource_kind: kind, operation_id })),
    get: settings(z.strictObject({ ...base, id: resourceIdSchema }), v => ({ kind: "get", identity: identity(v.scope, v.id) })),
    read: settings(z.strictObject({ ...base, ref, ...range }), ({ ref, offset, limit }) => ({ kind: "read", page: { ref, offset, limit } })),
    history: settings(z.strictObject({ ...base, id: resourceIdSchema, cursor: resourceHistoryCursorSchema.optional() }),
      v => ({ kind: "history", identity: identity(v.scope, v.id), cursor: v.cursor })),
    clone: settings(z.strictObject({ ...mutation, id: resourceIdSchema, source: ref }),
      v => ({ kind: "clone", id: v.id, source: v.source })),
    restoreVersion: settings(z.strictObject({ ...state, source: ref }).refine(v =>
      v.source.id === v.id && sameResourceScope(v.scope, v.source.scope)), v => ({
      kind: "restore_version", resource_kind: kind, id: v.id, source: v.source,
      expected_revision: v.expected_revision, expected_state_revision: v.expected_state_revision,
    })),
    enable: settings(z.strictObject({ ...state, enabled: z.boolean() }), v => ({
      kind: "set_enabled", resource_kind: kind, id: v.id, enabled: v.enabled,
      expected_revision: v.expected_revision, expected_state_revision: v.expected_state_revision,
    })),
    getDefault: settings(z.strictObject(base), () => ({ kind: "get_default", resource_kind: kind })),
    setDefault: settings(z.strictObject({ ...mutation, expected_revision: revision.nullable(), target: ref.nullable() }),
      v => ({ kind: "set_default", resource_kind: kind, expected_revision: v.expected_revision, target: v.target })),
    validate: lifecycle("validate"), trash: lifecycle("trash"), restore: lifecycle("restore"),
    rebuild: lifecycle("rebuild_projection"),
  };
}
const knowledge = resourceCommands("knowledge");
const skills = resourceCommands("skill");
const assetRange = z.strictObject({
  ...assetVersion, entry_id: z.string().min(1).max(128).optional(),
  offset: revision.default(0), limit: z.number().int().min(1).max(1048576).default(262144),
}).refine(matchScope);

export const creationCliLibrarySchemas = {
  "asset-scopes": command(z.strictObject({ schema_version: z.literal(1) }), () => ({ library: "scopes" })),
  "asset-list": command(z.strictObject({ ...base, filter: assetFilter.prefault({}) }),
    v => ({ library: "material", scope: v.scope, action: { kind: "list", filter: v.filter } })),
  "asset-read": command(z.strictObject(assetVersion).refine(matchScope),
    v => ({ library: "material", scope: v.scope, action: { kind: "read", version: v.version } })),
  "asset-manifest": settings(z.strictObject(assetVersion).refine(matchScope), v => ({ kind: "read_asset", version: v.version })),
  "asset-preview": command(assetRange, ({ schema_version, entry_id, ...fields }) =>
    ({ library: "preview", ...fields, ...(entry_id ? { entry_id } : {}) })),
  "asset-read-file": command(assetRange, ({ schema_version, entry_id, ...fields }) =>
    ({ library: "read-file", ...fields, ...(entry_id ? { entry_id } : {}) })),
  "asset-create": command(z.strictObject({ ...material, ...metadata, text: materialTextSchema }),
    ({ schema_version, scope, ...fields }) => ({ library: "material", scope, action: { kind: "create", ...fields } })),
  "asset-import": command(z.strictObject({ ...material, ...metadata, path }),
    ({ schema_version, ...fields }) => ({ library: "asset-file", ...fields })),
  "asset-edit": command(z.strictObject({ ...material, ...metadata, version: assetVersionRefSchema,
    path: path.optional(), text: materialTextSchema.optional() }).refine(matchScope).refine(v => !v.path || v.text === undefined),
    ({ schema_version, scope, path, text, ...fields }) => path
      ? { library: "asset-file", scope, path, ...fields }
      : { library: "material", scope, action: { kind: "edit", text, ...fields } }),
  "asset-operation": command(z.strictObject(material),
    v => ({ library: "material", scope: v.scope, action: { kind: "operation", operation_id: v.operation_id } })),
  "asset-delete-impact": command(z.strictObject({ ...base, asset_id: assetVersionRefSchema.shape.asset_id }),
    v => ({ library: "material", scope: v.scope, action: { kind: "delete_impact", asset_id: v.asset_id } })),
  "asset-delete": command(z.strictObject({ ...material, version: assetVersionRefSchema }).refine(matchScope),
    v => ({ library: "material", scope: v.scope, action: { kind: "delete", operation_id: v.operation_id, version: v.version } })),

  "library-changes": settings(z.strictObject({ ...base, after_revision: revision, cursor: resourceChangesCursorSchema.optional() }),
    v => ({ kind: "changes", after_revision: v.after_revision, cursor: v.cursor })),
  "knowledge-collections": settings(z.strictObject(filter), ({ schema_version, scope, ...options }) =>
    ({ kind: "list", resource_kind: "knowledge", knowledge_subtype: "collection", ...options })),
  "knowledge-documents": settings(z.strictObject({ ...filter, collection_id: resourceIdSchema }),
    ({ schema_version, scope, collection_id, ...options }) => ({ kind: "list", resource_kind: "knowledge", knowledge_subtype: "document",
      knowledge_collection: { kind: "knowledge", id: collection_id, scope }, ...options })),
  "knowledge-get": knowledge.get,
  "knowledge-operation": knowledge.operation,
  "knowledge-read": knowledge.read,
  "knowledge-read-section": settings(z.strictObject({ ...base, ref: collection, section_id: resourceIdSchema, ...range }),
    v => ({ kind: "read_section", ref: v.ref, section_id: v.section_id, offset: v.offset, limit: v.limit })),
  "knowledge-collection-save": settings(z.strictObject({ ...save, description: z.string() }),
    ({ scope, schema_version, operation_id, ...fields }) => ({ kind: "save_collection", ...fields })),
  "knowledge-document-save": settings(z.strictObject({ ...save, collection_ref: collection, text: z.string() }),
    ({ scope, schema_version, operation_id, collection_ref, ...fields }) => ({ kind: "save_document", collection: collection_ref, ...fields })),
  "knowledge-import": command(z.strictObject({ ...mutation, collection_ref: collection, path }).refine(matchCollection),
    ({ schema_version, ...fields }) => ({ library: "knowledge-import", ...fields })),
  "knowledge-prepare": settings(z.strictObject({ ...mutation, ref: collection }), v => ({ kind: "prepare_system", ref: v.ref })),
  "knowledge-history": knowledge.history,
  "knowledge-clone": knowledge.clone,
  "knowledge-restore-version": knowledge.restoreVersion,
  "knowledge-enable": knowledge.enable,
  "knowledge-validate": knowledge.validate,
  "knowledge-rebuild": knowledge.rebuild,
  "knowledge-trash": knowledge.trash,
  "knowledge-restore": knowledge.restore,
  "knowledge-get-default": knowledge.getDefault,
  "knowledge-set-default": knowledge.setDefault,

  "skill-list": settings(z.strictObject(filter), ({ scope, schema_version, ...options }) =>
    ({ kind: "list", resource_kind: "skill", ...options })),
  "skill-get": skills.get,
  "skill-operation": skills.operation,
  "skill-read": skills.read,
  "skill-read-file": settings(z.strictObject({ ...base, ref: skill, path: settingsSkillPathSchema, ...range }),
    v => ({ kind: "read_skill_file", ref: v.ref, path: v.path, offset: v.offset, limit: v.limit })),
  "skill-save": settings(z.strictObject({ ...save, body: settingsSkillBodySchema }),
    ({ scope, schema_version, operation_id, ...fields }) => ({ kind: "save_skill", ...fields })),
  "skill-import": command(z.strictObject({ ...mutation, path }), ({ schema_version, ...fields }) => ({ library: "skill-import", ...fields })),
  "skill-export": command(z.strictObject({ ...base, ref: skill, path }).refine(v => sameResourceScope(v.scope, v.ref.scope)),
    ({ schema_version, ...fields }) => ({ library: "skill-export", ...fields })),
  "skill-history": skills.history,
  "skill-clone": skills.clone,
  "skill-restore-version": skills.restoreVersion,
  "skill-enable": skills.enable,
  "skill-validate": skills.validate,
  "skill-trash": skills.trash,
  "skill-restore": skills.restore,
  "skill-get-default": skills.getDefault,
  "skill-set-default": skills.setDefault,
  "skill-effect-status": settings(z.strictObject({ ...base, effect_operation_id: resourceOperationIdSchema }),
    v => ({ kind: "effect_status", resource_kind: "skill", effect_operation_id: v.effect_operation_id })),
  "skill-effect": settings(z.strictObject({ ...base, id: resourceIdSchema }),
    v => ({ kind: "effect_for_resource", identity: { kind: "skill", id: v.id, scope: v.scope } })),
  "skill-cancel": settings(z.strictObject({ ...mutation, effect_operation_id: resourceOperationIdSchema }),
    v => ({ kind: "cancel_effect", resource_kind: "skill", effect_operation_id: v.effect_operation_id })),
};
