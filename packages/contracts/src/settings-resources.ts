import { z } from "zod";
import { projectIdSchema, resourceIdSchema, sameResourceRevision, resourceIdentitySchema, resourceRevisionRefSchema, resourceMutableFieldsSchema, resourceCatalogCursorSchema, resourceCatalogPageSchema, resourceDescriptorSchema, resourceChangesCursorSchema, resourceChangesPageSchema, resourceDefaultBindingSchema, resourceScopeSchema, sha256Schema, resourceOperationIdSchema, resourceCommitReceiptSchema, taskIdSchema } from "@onepix/domain";
import { resourceHistoryCursorSchema, resourceHistoryPageSchema } from "@onepix/application";
import { resourceReadInputSchema, resourceReadPageSchema, resourceTextPageSchema, resourceTextSourcePageSchema, resourceMutationOutcomeSchema, knowledgeResourceBodySchema, memoryResourceBodySchema, skillResourceBodySchema } from "@onepix/library-management";
import { styleProfileBodySchema } from "@onepix/domain";
import { skillBundlePathV2Schema } from "@onepix/skills";
import { historyMediaDescriptorSchema } from "./history-utility.js";
import { historyMediaRefSchema } from "./history.js";
const resourceKind = z.enum(["knowledge", "memory", "skill", "style"]);
const legacyResourceKind = z.enum(["knowledge", "memory", "skill", "style"]);
const revision = z.number().int().safe().nonnegative();
const identity = resourceIdentitySchema.extend({
  kind: resourceKind
});
const ref = resourceRevisionRefSchema.extend({
  kind: resourceKind
});
const save = {
  id: resourceIdSchema,
  expected_revision: revision.nullable(),
  fields: resourceMutableFieldsSchema
};
const lifecycle = {
  id: resourceIdSchema,
  resource_kind: legacyResourceKind,
  expected_revision: revision,
  expected_state_revision: revision
};
export const settingsResourceActionSchema = z.discriminatedUnion("kind", [z.object({kind:z.literal("prepare_system"),ref:resourceRevisionRefSchema.extend({kind:z.enum(["style","knowledge"])}).strict()}).strict(),z.object({
  kind: z.literal("recovery_list"),
  resource_kind: legacyResourceKind,
  offset: revision
}).strict(), z.object({
  kind: z.literal("recovery_read"),
  resource_kind: legacyResourceKind.optional(),
  source_id: resourceIdSchema,
  source_revision: revision,
  source_digest: sha256Schema,
  offset: revision
}).strict(), z.object({
  kind: z.literal("recover"),
  resource_kind: resourceKind,
  source_id: resourceIdSchema,
  source_revision: revision,
  source_digest: sha256Schema,
  id: resourceIdSchema,
  collection: resourceRevisionRefSchema.extend({
    kind: z.literal("knowledge")
  }).optional()
}).strict(), z.object({
  kind: z.literal("list"),
  resource_kind: resourceKind,
  query: z.string().max(2048),
  lifecycle: z.enum(["live", "trashed", "all"]),
  cursor: resourceCatalogCursorSchema.optional()
}).strict(), z.object({
  kind: z.literal("get"),
  identity
}).strict(), z.object({
  kind: z.literal("read"),
  page: resourceReadInputSchema.extend({
    ref
  }).strict()
}).strict(), z.object({
  kind: z.literal("history"),
  identity,
  cursor: resourceHistoryCursorSchema.optional()
}).strict(), z.object({
  kind: z.literal("changes"),
  after_revision: revision,
  cursor: resourceChangesCursorSchema.optional()
}).strict(), z.object({
  kind: z.literal("get_default"),
  resource_kind: resourceKind
}).strict(), z.object({
  kind: z.literal("read_section"),
  ref: resourceRevisionRefSchema.extend({
    kind: z.literal("knowledge")
  }),
  section_id: resourceIdSchema,
  offset: revision,
  limit: z.number().int().min(4).max(65536)
}).strict(), z.object({
  kind: z.literal("effect_status"),
  effect_operation_id: resourceOperationIdSchema,
  resource_kind: z.enum(["skill","style"])
}).strict(), z.object({
  kind: z.literal("effect_for_resource"),
  identity: resourceIdentitySchema.extend({kind:z.enum(["skill","style"])})
}).strict(), z.object({
  kind: z.literal("cancel_effect"),
  effect_operation_id: resourceOperationIdSchema,
  resource_kind: z.enum(["skill","style"])
}).strict(), z.object({
  kind: z.literal("style_preview_media"),
  ref: resourceRevisionRefSchema.extend({ kind: z.literal("style") }).strict()
}).strict(), z.object({
  kind: z.literal("read_skill_file"),
  ref: resourceRevisionRefSchema.extend({ kind: z.literal("skill") }),
  path: skillBundlePathV2Schema,
  offset: revision,
  limit: z.number().int().min(4).max(65536)
}).strict(), z.object({
  kind: z.literal("save_memory"),
  ...save,
  preference_key: memoryResourceBodySchema.shape.preference_key,
  content: memoryResourceBodySchema.shape.content
}).strict(), z.object({
  kind: z.literal("save_collection"),
  ...save,
  description: knowledgeResourceBodySchema.options[0].shape.description
}).strict(), z.object({
  kind: z.literal("save_document"),
  ...save,
  collection: resourceRevisionRefSchema.extend({
    kind: z.literal("knowledge")
  }),
  text: z.string().min(1).max(65536).refine(value => new TextEncoder().encode(value).length <= 65536)
}).strict(), z.object({
  kind: z.literal("save_skill"),
  ...save,
  body: skillResourceBodySchema
}).strict(), z.object({
  kind: z.literal("save_style"),
  ...save,
  body: styleProfileBodySchema
}).strict(), z.object({
  kind: z.literal("lifecycle"),
  ...lifecycle,
  action: z.enum(["validate", "rebuild_projection", "trash", "restore"])
}).strict(), z.object({
  kind: z.literal("set_enabled"),
  ...lifecycle,
  enabled: z.boolean()
}).strict(), z.object({
  kind: z.literal("clone"),
  id: resourceIdSchema,
  source: ref
}).strict(), z.object({
  kind: z.literal("restore_version"),
  ...lifecycle,
  source: ref
}).strict(), z.object({
  kind: z.literal("set_default"),
  resource_kind: resourceKind,
  expected_revision: revision.nullable(),
  target: ref.nullable()
}).strict(), z.object({
  kind: z.literal("pending")
}).strict(), z.object({
  kind: z.literal("retry")
}).strict()]);
export const settingsResourceRequestSchema = z.object({
  target: z.object({
    kind: z.literal("workspace"),
    project_id: projectIdSchema.optional()
  }).strict(),
  action: settingsResourceActionSchema
}).strict();
/** Bounded read-only projection of immutable trial pins and original action outcomes. */
export const skillTrialStatusSchema = z.object({
  schema_version:z.literal(1), trial_id:z.string().regex(/^trial_[a-f0-9]{32}$/u),
  candidate_ref:resourceRevisionRefSchema.extend({kind:z.literal("skill")}),
  state:z.enum(["admitted","running","awaiting_evidence","passed","failed","closed","superseded"]),
  issues:z.array(z.string().max(512)).max(16),
  evidence:z.array(z.object({action_event_id:z.string().min(1).max(128),command:z.string().min(1).max(128),status:z.enum(["running","succeeded","failed","unknown"])}).strict()).max(16),
}).strict();
export type SkillTrialStatus = z.infer<typeof skillTrialStatusSchema>;
export const settingsResourceValueSchema = z.discriminatedUnion("kind", [z.object({kind:z.literal("system_preparation"),ref:resourceRevisionRefSchema.extend({kind:z.enum(["style","knowledge"])}).strict(),state:z.enum(["ready","failed","pending"]),issues:z.array(z.string().max(2048)).max(32)}).strict(),z.object({
  kind: z.literal("recovery_list"),
  items: z.array(z.object({
    id: resourceIdSchema,
    revision,
    digest: sha256Schema,
    scope: resourceScopeSchema,
    name: z.string().max(256),
    kind: z.enum(["memory", "knowledge-collection", "knowledge-document", "skill", "style"]),
    origin: z.string().max(64),
    status: z.string().max(64)
  }).strict()).max(16),
  offset: revision,
  total_count: revision,
  next_offset: revision.optional()
}).strict(), z.object({
  kind: z.literal("recovery_read"),
  page: resourceTextPageSchema
}).strict(), z.object({
  kind: z.literal("list"),
  page: resourceCatalogPageSchema
}).strict(), z.object({
  kind: z.literal("get"),
  skill_trials:z.array(skillTrialStatusSchema).max(16).optional(),
  skill_trial_issues:z.array(z.string().min(1).max(512)).max(16).optional(),
  descriptor: resourceDescriptorSchema.nullable(),
  body_summary: z.object({
    subtype: z.enum(["memory", "collection", "document", "skill", "style"]),
    collection: resourceRevisionRefSchema.optional()
  }).strict().nullable()
}).strict().superRefine((value,ctx)=>{
  if(value.skill_trials?.some(trial=>!value.descriptor||value.descriptor.ref.kind!=="skill"||!sameResourceRevision(trial.candidate_ref,value.descriptor.ref)))ctx.addIssue({code:"custom",path:["skill_trials"],message:"Trial detail must name the exact selected Skill candidate"});
}), z.object({
  kind: z.literal("read"),
  page: resourceReadPageSchema
}).strict(), z.object({
  kind: z.literal("history"),
  page: resourceHistoryPageSchema
}).strict(), z.object({
  kind: z.literal("changes"),
  page: resourceChangesPageSchema
}).strict(), z.object({
  kind: z.literal("get_default"),
  binding: resourceDefaultBindingSchema.nullable()
}).strict(), z.object({
  kind: z.literal("read_section"),
  page: resourceTextPageSchema
}).strict(), z.object({
  kind: z.literal("effect_status"),
  effect_operation_id: resourceOperationIdSchema,
  resource_kind: z.enum(["skill","style"]),
  phase: z.enum(["admitted","task_bound","capturing_model","model_bound","incomplete","completed"]),
  cancelled: z.boolean(),
  revision,
  task_id: taskIdSchema.optional(),
  original_receipt: resourceCommitReceiptSchema.optional(),
  completion_receipt: resourceCommitReceiptSchema.optional()
}).strict(), z.object({
  kind: z.literal("effect_absent")
}).strict(), z.object({
  kind: z.literal("style_preview_media_descriptor"),
  video: historyMediaDescriptorSchema,
  thumbnail: historyMediaDescriptorSchema
}).strict(), z.object({
  kind: z.literal("style_preview_media"),
  video: historyMediaRefSchema,
  thumbnail: historyMediaRefSchema
}).strict(), z.object({
  kind: z.literal("read_skill_file"),
  page: resourceTextSourcePageSchema
}).strict(), z.object({
  kind: z.literal("mutation"),
  outcome: resourceMutationOutcomeSchema
}).strict(), z.object({
  kind: z.literal("pending"),
  action: settingsResourceActionSchema.nullable(),
  running: z.boolean(),
  effect_operation_id: resourceOperationIdSchema.optional(),
  import_pending: z.boolean().optional()
}).strict()]);
export type SettingsResourceRequest = z.infer<typeof settingsResourceRequestSchema>;
export type SettingsResourceAction = z.infer<typeof settingsResourceActionSchema>;
export type SettingsResourceValue = z.infer<typeof settingsResourceValueSchema>;
export function isSettingsResourceMutation(action: SettingsResourceAction): boolean {
  return ["prepare_system", "recover", "save_memory", "save_collection", "save_document", "save_skill", "save_style", "lifecycle", "set_enabled", "clone", "restore_version", "set_default"].includes(action.kind);
}
