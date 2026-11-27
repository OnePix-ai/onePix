import {z} from "zod";
import {screenplaySchema} from "./screenplay.js";
import {productionIdSchema as id,productionRevisionRefSchema} from "./production-assets.js";
import {sha256Schema,resourceRefSchema} from "./media-ref.js";
import {taskSessionIdSchema} from "./task-session.js";
import {taskIdSchema} from "./ids.js";
import {projectIdSchema} from "./project-workspace.js";
import {productionVoiceSchema} from "./production-assets.js";
import {resourceRevisionRefSchema} from "./resources.js";
import {assetVersionRefSchema} from "./asset-version.js";
const revision=z.number().int().safe().nonnegative(),text=z.string().min(1).max(4096);
const unique=(rows:readonly string[])=>new Set(rows).size===rows.length;
export const seriesAudioCueLimit=32;
export const seriesAudioCueRoleSchema=z.enum(["music","effect"]);
export const seriesEpisodeAudioGapSchema=z.object({
 cue_id:id,
 role:seriesAudioCueRoleSchema,
 reason:z.enum(["source_required","source_unavailable","cue_mismatch","final_audio_missing","episode_output_missing"]),
}).strict();
export const seriesEpisodeAudioGapsSchema=z.array(seriesEpisodeAudioGapSchema).min(1).max(seriesAudioCueLimit)
 .refine(rows=>unique(rows.map(row=>row.cue_id)),"series_audio_gap_duplicate_cue");
export type SeriesEpisodeAudioGap=z.infer<typeof seriesEpisodeAudioGapSchema>;
export const seriesManifestSchema=z.object({schema_version:z.literal(1),series_id:id,project_id:projectIdSchema,revision,title:z.string().min(1).max(256),groups:z.array(z.object({group_id:id,title:z.string().min(1).max(256)}).strict()).max(32),episodes:z.array(z.object({episode_id:id,display_number:revision.min(1),title:z.string().min(1).max(256),group_id:id.optional(),source:resourceRefSchema.optional(),input:resourceRefSchema.optional()}).strict()).min(1).max(12),order:z.array(id).min(1).max(12)}).strict().superRefine((value,ctx)=>{
 if(!unique(value.episodes.map(row=>row.episode_id))||!unique(value.order)||value.order.length!==value.episodes.length||value.order.some(key=>!value.episodes.some(row=>row.episode_id===key))||!unique(value.groups.map(row=>row.group_id))||value.episodes.some(row=>row.group_id&&!value.groups.some(group=>group.group_id===row.group_id)))ctx.addIssue({code:"custom",message:"series_manifest_identity"});
});
export type SeriesManifestV1=z.infer<typeof seriesManifestSchema>;
export const seriesBibleSchema=z.object({schema_version:z.literal(1),series_id:id,revision,premise:text,rules:z.array(z.object({id,text,locked:z.boolean()}).strict()).max(128),entities:z.array(z.object({entity_id:id,name:z.string().min(1).max(256),category:z.enum(["human","animal","object","scene","other"]),aliases:z.array(z.string().min(1).max(128)).max(16),asset:assetVersionRefSchema.optional()}).strict()).max(128)}).strict().refine(value=>unique(value.entities.map(row=>row.entity_id))&&unique(value.rules.map(row=>row.id)),"series_bible_identity");
export type SeriesBibleV1=z.infer<typeof seriesBibleSchema>;
/** Unknown, explicitly false, and audience disclosure are separate canonical facts. */
export const storyValueSchema=z.discriminatedUnion("status",[z.object({status:z.literal("unknown")}).strict(),z.object({status:z.literal("known"),value:z.union([z.string().max(4096),z.boolean(),z.number().finite().safe()])}).strict()]);
export const storyTimeSchema=z.object({anchor:id,offset_minutes:z.number().int().safe()}).strict();
export const storyStateContentSchema=z.object({schema_version:z.literal(1),series_id:id,story_time:storyTimeSchema,facts:z.array(z.object({fact_id:id,value:storyValueSchema,locked:z.boolean().optional()}).strict()).max(1024),knowledge:z.array(z.object({entity_id:id,fact_id:id,value:storyValueSchema}).strict()).max(4096),audience:z.array(z.object({fact_id:id,revealed:z.boolean()}).strict()).max(1024),entity_states:z.array(z.object({entity_id:id,properties:z.array(z.object({property_id:id,value:storyValueSchema}).strict()).max(64)}).strict()).max(128)}).strict().superRefine((value,ctx)=>{
 if(!unique(value.facts.map(row=>row.fact_id))||!unique(value.knowledge.map(row=>`${row.entity_id}:${row.fact_id}`))||!unique(value.audience.map(row=>row.fact_id))||!unique(value.entity_states.map(row=>row.entity_id))||value.entity_states.some(row=>!unique(row.properties.map(p=>p.property_id)))||[...value.knowledge,...value.audience].some(row=>!value.facts.some(fact=>fact.fact_id===row.fact_id)))ctx.addIssue({code:"custom",message:"series_story_state_identity"});
});
export const storyStateSnapshotSchema=z.object({schema_version:z.literal(1),content:storyStateContentSchema,digest:sha256Schema}).strict();
export type StoryStateSnapshotV1=z.infer<typeof storyStateSnapshotSchema>;
export const storyEvidenceSchema=z.discriminatedUnion("kind",[z.object({scene_id:id,kind:z.literal("utterance"),utterance_id:id,start:revision,end:revision,quote:text}).strict(),z.object({scene_id:id,kind:z.literal("action"),start:revision,end:revision,quote:text}).strict()]);
export const storyRequirementSchema=z.discriminatedUnion("kind",[z.object({kind:z.literal("fact"),fact_id:id,value:storyValueSchema}).strict(),z.object({kind:z.literal("knowledge"),entity_id:id,fact_id:id,value:storyValueSchema}).strict(),z.object({kind:z.literal("audience"),fact_id:id,revealed:z.boolean()}).strict()]);
export const storyChangeSchema=z.discriminatedUnion("kind",[
 z.object({kind:z.literal("fact"),fact_id:id,before:storyValueSchema,after:storyValueSchema,evidence:storyEvidenceSchema}).strict(),
 z.object({kind:z.literal("knowledge"),entity_id:id,fact_id:id,before:storyValueSchema,after:storyValueSchema,evidence:storyEvidenceSchema}).strict(),
 z.object({kind:z.literal("audience"),fact_id:id,before:z.boolean(),after:z.boolean(),evidence:storyEvidenceSchema}).strict(),
 z.object({kind:z.literal("entity"),entity_id:id,property_id:id,before:storyValueSchema,after:storyValueSchema,evidence:storyEvidenceSchema}).strict(),
 z.object({kind:z.literal("time"),before:storyTimeSchema,after:storyTimeSchema,evidence:storyEvidenceSchema}).strict(),
]);
export const storyStateCommitSchema=z.object({schema_version:z.literal(1),series_id:id,episode_id:id,input_state_digest:sha256Schema,screenplay:productionRevisionRefSchema,requires:z.array(storyRequirementSchema).max(128),changes:z.array(storyChangeSchema).max(256),output_state:storyStateSnapshotSchema,digest:sha256Schema}).strict();
export type StoryStateCommitV1=z.infer<typeof storyStateCommitSchema>;
export const episodeOutlineSchema=z.object({schema_version:z.literal(1),series_id:id,episode_id:id,revision,objective:text,beats:z.array(text).max(32),required_facts:z.array(id).max(128),expected_changes:z.array(storyRequirementSchema).max(128).default([]),forbidden_reveals:z.array(id).max(128),predecessor_episode_id:id.optional(),input_state_digest:sha256Schema}).strict().refine(value=>unique(value.required_facts)&&unique(value.forbidden_reveals)&&value.predecessor_episode_id!==value.episode_id&&!value.required_facts.some(key=>value.forbidden_reveals.includes(key)),"series_outline_conflict");
export type EpisodeOutlineV1=z.infer<typeof episodeOutlineSchema>;
export const episodeContextPackSchema=z.object({schema_version:z.literal(1),series_id:id,episode_id:id,input_state_digest:sha256Schema,max_input_bytes:z.number().int().min(1024).max(65536),body:z.string().max(65536),body_digest:sha256Schema,dependencies:z.array(z.object({kind:z.enum(["bible","outline","state","entity","rule","source-span"]),id,digest:sha256Schema}).strict()).max(512),digest:sha256Schema}).strict();
export type EpisodeContextPackV1=z.infer<typeof episodeContextPackSchema>;
export const episodeInputSnapshotSchema=z.object({schema_version:z.literal(1),series_id:id,episode_id:id,context:resourceRefSchema,context_digest:sha256Schema,screenplay:productionRevisionRefSchema,screenplay_reference:resourceRefSchema,state_commit:resourceRefSchema,state_commit_digest:sha256Schema,input_state_digest:sha256Schema,output_state_digest:sha256Schema,entity_bindings:z.array(z.object({entity_id:id,instance_id:id,role_id:id.optional()}).strict()).max(128),assets:z.array(z.object({entity_id:id,version:assetVersionRefSchema,adoption:resourceRefSchema}).strict()).max(128),voices:z.array(z.object({role_id:id,voice:productionVoiceSchema}).strict()).max(64),styles:z.array(resourceRevisionRefSchema).max(32),provider_snapshot_digest:sha256Schema,digest:sha256Schema}).strict().refine(value=>unique(value.entity_bindings.map(row=>row.entity_id))&&unique(value.entity_bindings.map(row=>row.instance_id))&&unique(value.entity_bindings.flatMap(row=>row.role_id?[row.role_id]:[]))&&unique(value.assets.map(row=>row.entity_id))&&unique(value.voices.map(row=>row.role_id)),"series_episode_duplicate_binding");
export type EpisodeInputSnapshotV1=z.infer<typeof episodeInputSnapshotSchema>;

const maxScriptChanges = 256;
export const seriesScriptProposalSchema=z.object({screenplay:screenplaySchema,requires:z.array(storyRequirementSchema).max(128),changes:z.array(storyChangeSchema).max(maxScriptChanges)}).strict();

const { source_map: _sourceMap, ...generatedScreenplayFields } = screenplaySchema.shape;
const [utteranceEvidence, actionEvidence] = storyEvidenceSchema.options;
const generatedStoryEvidence = z.discriminatedUnion("kind", [
  utteranceEvidence.omit({ start: true, end: true }),
  actionEvidence.omit({ start: true, end: true }),
]);
const [factChange, knowledgeChange, audienceChange, entityChange, timeChange] = storyChangeSchema.options;
const evidenceField = { evidence: generatedStoryEvidence };
const generatedStoryChange = z.discriminatedUnion("kind", [
  factChange.extend(evidenceField),
  knowledgeChange.extend(evidenceField),
  audienceChange.extend(evidenceField),
  entityChange.extend(evidenceField),
  timeChange.extend(evidenceField),
]);

/** The model authors text and quotes. The script adapter seals canonical evidence offsets. */
export const generatedSeriesScriptProposalSchema = seriesScriptProposalSchema.extend({
  screenplay: z.strictObject(generatedScreenplayFields),
  changes: z.array(generatedStoryChange).max(maxScriptChanges),
});
export const seriesExecutionPlanSchema=z.object({schema_version:z.literal(1),id,series_id:id,project_id:projectIdSchema,phase:z.enum(["preparation","production"]),root:z.object({task_id:taskIdSchema,operation_id:id,identity_digest:sha256Schema,admission_digest:sha256Schema,provider_snapshot_digest:sha256Schema,allowance_owner_id:sha256Schema}).strict(),requested_episode_ids:z.array(id).min(1).max(12),max_input_bytes:z.number().int().min(1024).max(65536),repair_limits:z.object({local:z.literal(2),paid_rounds:z.union([z.literal(0),z.literal(1)]),media_nodes:z.literal(3)}).strict(),nodes:z.array(z.object({id,pipeline_id:z.enum(["asset-preparation","short-drama"]),episode_id:id.optional(),request:resourceRefSchema,document:resourceRefSchema,input_snapshot:resourceRefSchema.optional()}).strict()).min(1).max(13),edges:z.array(z.object({from:id,to:id,kind:z.enum(["story","asset","media","quality"])}).strict()).max(256),digest:sha256Schema}).strict().superRefine((value,ctx)=>{
 if(!unique(value.requested_episode_ids)||!unique(value.nodes.map(row=>row.id))||value.nodes.some(row=>row.request.task_id!==value.root.task_id||row.document.task_id!==value.root.task_id||row.input_snapshot&&row.input_snapshot.task_id!==value.root.task_id||row.pipeline_id==="short-drama"&&(!row.episode_id||!value.requested_episode_ids.includes(row.episode_id)||!row.input_snapshot)||row.pipeline_id==="asset-preparation"&&Boolean(row.episode_id))||value.phase==="preparation"&&value.nodes.some(row=>row.pipeline_id!=="asset-preparation")||value.phase==="production"&&value.requested_episode_ids.some(id=>value.nodes.filter(row=>row.episode_id===id).length!==1)||value.edges.some(row=>row.from===row.to||!value.nodes.some(node=>node.id===row.from)||!value.nodes.some(node=>node.id===row.to)))ctx.addIssue({code:"custom",message:"series_execution_plan_scope"});
});
export type SeriesExecutionPlanV1=z.infer<typeof seriesExecutionPlanSchema>;
export const seriesNodeCheckpointRecoverySchema = z.object({
 checkpoint_digest: sha256Schema,
 failure_digest: sha256Schema,
}).strict();
export type SeriesNodeCheckpointRecoveryV1 = z.infer<typeof seriesNodeCheckpointRecoverySchema>;
export const seriesRunNodeSchema=z.object({id,pipeline_id:z.enum(["asset-preparation","short-drama"]),episode_id:id.optional(),task_id:taskIdSchema,task_session_id:taskSessionIdSchema,operation_id:id,work_id:id,plan:resourceRefSchema,request:resourceRefSchema,document:resourceRefSchema,input_snapshot:resourceRefSchema.optional(),status:z.enum(["planned","ready","dispatched","running","succeeded","failed","blocked","cancelled","unknown"]),cancel_requested:z.boolean(),result:resourceRefSchema.optional(),late_result:resourceRefSchema.optional(),reason:z.string().max(2048).optional(),review:z.object({stage:z.string().min(1).max(128)}).strict().optional(),checkpoint_recovery:seriesNodeCheckpointRecoverySchema.optional()}).strict()
 .refine(value=>(value.status!=="succeeded"||Boolean(value.result))&&(!value.result||value.result.task_id===value.task_id)&&(!value.late_result||value.late_result.task_id===value.task_id),"series_run_result_owner")
 .refine(value=>!value.checkpoint_recovery||value.pipeline_id==="short-drama"&&Boolean(value.episode_id)&&["unknown","running","succeeded","failed","cancelled"].includes(value.status),"series_run_checkpoint_recovery_scope");
export const seriesRunJournalSchema=z.object({schema_version:z.literal(1),id,revision,series_id:id,project_id:projectIdSchema,root:seriesExecutionPlanSchema.shape.root,plan:resourceRefSchema,plan_digest:sha256Schema,plans:z.array(z.object({reference:resourceRefSchema,digest:sha256Schema}).strict()).min(1).max(8),nodes:z.array(seriesRunNodeSchema).min(1).max(64),active_media_node:id.nullable(),cancelled:z.boolean(),cancelled_episode_ids:z.array(id).max(12)}).strict().superRefine((value,ctx)=>{
 const active=value.nodes.filter(row=>["dispatched","running","unknown"].includes(row.status));if(!unique(value.nodes.map(row=>row.id))||!unique(value.nodes.map(row=>row.task_id))||!unique(value.cancelled_episode_ids)||active.length>1||active.length!==(value.active_media_node===null?0:1)||active.length===1&&active[0]!.id!==value.active_media_node||!value.plans.some(row=>row.digest===value.plan_digest&&row.reference.digest===value.plan.digest)||value.nodes.some(row=>!value.plans.some(plan=>plan.reference.digest===row.plan.digest)))ctx.addIssue({code:"custom",message:"series_run_identity_or_media_slot"});
});
export type SeriesRunJournalV1=z.infer<typeof seriesRunJournalSchema>;
export type SeriesRunNodeV1=z.infer<typeof seriesRunNodeSchema>;
