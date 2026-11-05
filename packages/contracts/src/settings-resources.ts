import {materialActionSchema,materialValueSchema} from "@onepix/application";
import { z } from "zod";
import {assetVersionRefSchema,assetVersionManifestSchema} from "@onepix/domain";
import { projectIdSchema, resourceIdSchema, sameResourceRevision, resourceIdentitySchema, resourceRevisionRefSchema, resourceMutableFieldsSchema, resourceCatalogCursorSchema, resourceCatalogPageSchema, resourceDescriptorSchema, resourceChangesCursorSchema, resourceChangesPageSchema, resourceDefaultBindingSchema,   resourceOperationIdSchema, resourceCommitReceiptSchema, taskIdSchema } from "@onepix/domain";
import { resourceHistoryCursorSchema, resourceHistoryPageSchema } from "@onepix/application";
import { resourceReadInputSchema, resourceReadPageSchema, resourceTextPageSchema, resourceTextSourcePageSchema, resourceMutationOutcomeSchema, knowledgeResourceBodySchema, memoryResourceBodySchema, skillResourceBodySchema } from "@onepix/library-management";
import { stylePreviewCaseSchema, styleSourceBodySchema } from "@onepix/domain";
import { skillBundlePathV2Schema } from "@onepix/skills";
import { historyMediaDescriptorSchema } from "./history-utility.js";
import { historyMediaRefSchema } from "./history.js";
const resourceKind = z.enum(["knowledge", "memory", "skill", "style"]);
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
  resource_kind: resourceKind,
  expected_revision: revision,
  expected_state_revision: revision
};
export const settingsResourceActionSchema = z.discriminatedUnion("kind", [z.object({kind:z.literal("material"),action:materialActionSchema}).strict(),z.object({kind:z.literal("read_asset"),version:assetVersionRefSchema}).strict(),z.object({kind:z.literal("upgrade_style"),ref:resourceRevisionRefSchema.extend({kind:z.literal("style")}).strict()}).strict(),z.object({kind:z.literal("prepare_style_preview"),ref:resourceRevisionRefSchema.extend({kind:z.literal("style")}).strict(),sample:stylePreviewCaseSchema}).strict(),z.object({kind:z.literal("prepare_system"),ref:resourceRevisionRefSchema.extend({kind:z.enum(["style","knowledge"])}).strict()}).strict(),   z.object({
  kind: z.literal("list"),
  resource_kind: resourceKind,
  query: z.string().max(2048),
  style_type: z.enum(["layout", "brand", "art", "camera", "preset"]).optional(),
  knowledge_subtype: z.enum(["collection", "document"]).optional(),
  knowledge_collection: resourceIdentitySchema.extend({ kind: z.literal("knowledge") }).strict().optional(),
  origin: resourceDescriptorSchema.shape.origin.optional(),
  updated_after: resourceDescriptorSchema.shape.updated_at.optional(),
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
  kind: z.literal("style_preview_media"),sample:stylePreviewCaseSchema.optional(),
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
  body: styleSourceBodySchema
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
export const settingsResourceValueSchema = z.discriminatedUnion("kind", [z.object({kind:z.literal("material"),value:materialValueSchema}).strict(),z.object({kind:z.literal("read_asset"),version:assetVersionRefSchema,manifest:assetVersionManifestSchema,current_version:assetVersionRefSchema.nullable(),lifecycle_revision:revision,archived:z.boolean(),files_verified:z.literal(false)}).strict(),z.object({kind:z.literal("style_preview_preparation"),ref:resourceRevisionRefSchema.extend({kind:z.literal("style")}).strict(),sample:stylePreviewCaseSchema,state:z.enum(["ready","pending"]),issues:z.array(z.string().max(2048)).max(32)}).strict(),z.object({kind:z.literal("style_preview_unavailable"),state:z.enum(["missing","pending"]),issues:z.array(z.string().max(2048)).max(32)}).strict(),z.object({kind:z.literal("system_preparation"),ref:resourceRevisionRefSchema.extend({kind:z.enum(["style","knowledge"])}).strict(),state:z.enum(["ready","failed","pending"]),issues:z.array(z.string().max(2048)).max(32)}).strict(),  z.object({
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
  if(action.kind==="material")return ["create","import","edit","delete","rebind"].includes(action.action.kind);
  return ["upgrade_style", "prepare_style_preview", "prepare_system", "save_memory", "save_collection", "save_document", "save_skill", "save_style", "lifecycle", "set_enabled", "clone", "restore_version", "set_default"].includes(action.kind);
}
