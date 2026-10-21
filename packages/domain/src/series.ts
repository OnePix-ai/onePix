import {z} from "zod";
import {screenplaySchema} from "./screenplay.js";
import {productionIdSchema as id,productionRevisionRefSchema} from "./production-assets.js";
import {sha256Schema,resourceRefSchema} from "./media-ref.js";
import {projectIdSchema} from "./project-workspace.js";
import {productionVoiceSchema} from "./production-assets.js";
import {resourceRevisionRefSchema} from "./resources.js";
import {assetVersionRefSchema} from "./asset-version.js";
const revision=z.number().int().safe().nonnegative(),text=z.string().min(1).max(4096);
const unique=(rows:readonly string[])=>new Set(rows).size===rows.length;
export const seriesManifestSchema=z.object({schema_version:z.literal(1),series_id:id,project_id:projectIdSchema,revision,title:z.string().min(1).max(256),groups:z.array(z.object({group_id:id,title:z.string().min(1).max(256)}).strict()).max(32),episodes:z.array(z.object({episode_id:id,display_number:revision.min(1),title:z.string().min(1).max(256),group_id:id.optional(),source:resourceRefSchema.optional(),input:resourceRefSchema.optional()}).strict()).min(1).max(12),order:z.array(id).min(1).max(12)}).strict().superRefine((value,ctx)=>{
 if(!unique(value.episodes.map(row=>row.episode_id))||!unique(value.order)||value.order.length!==value.episodes.length||value.order.some(key=>!value.episodes.some(row=>row.episode_id===key))||!unique(value.groups.map(row=>row.group_id))||value.episodes.some(row=>row.group_id&&!value.groups.some(group=>group.group_id===row.group_id)))ctx.addIssue({code:"custom",message:"series_manifest_identity"});
});
export type SeriesManifestV1=z.infer<typeof seriesManifestSchema>;
export const seriesBibleSchema=z.object({schema_version:z.literal(1),series_id:id,revision,premise:text,rules:z.array(z.object({id,text,locked:z.boolean()}).strict()).max(128),entities:z.array(z.object({entity_id:id,name:z.string().min(1).max(256),category:z.enum(["human","animal","object","scene","other"]),aliases:z.array(z.string().min(1).max(128)).max(16),asset:assetVersionRefSchema.optional()}).strict()).max(128)}).strict().refine(value=>unique(value.entities.map(row=>row.entity_id))&&unique(value.rules.map(row=>row.id)),"series_bible_identity");
export type SeriesBibleV1=z.infer<typeof seriesBibleSchema>;
/** Unknown, explicitly false, and audience disclosure are separate canonical facts. */
export const storyValueSchema=z.discriminatedUnion("status",[z.object({status:z.literal("unknown")}).strict(),z.object({status:z.literal("known"),value:z.union([z.string().max(4096),z.boolean(),z.number().finite().safe()])}).strict()]);
export const storyTimeSchema=z.object({anchor:id,offset_minutes:z.number().int().safe()}).strict();
export const storyStateContentSchema=z.object({schema_version:z.literal(1),series_id:id,story_time:storyTimeSchema,facts:z.array(z.object({fact_id:id,value:storyValueSchema,locked:z.boolean().optional()}).strict()).max(1024),knowledge:z.array(z.object({entity_id:id,fact_id:id,value:storyValueSchema}).strict()).max(4096),audience:z.array(z.object({fact_id:id,revealed:z.boolean()}).strict()).max(1024),entity_states:z.array(z.object({entity_id:id,properties:z.array(z.object({key:id,value:storyValueSchema}).strict()).max(64)}).strict()).max(128)}).strict().superRefine((value,ctx)=>{
 if(!unique(value.facts.map(row=>row.fact_id))||!unique(value.knowledge.map(row=>`${row.entity_id}:${row.fact_id}`))||!unique(value.audience.map(row=>row.fact_id))||!unique(value.entity_states.map(row=>row.entity_id))||value.entity_states.some(row=>!unique(row.properties.map(p=>p.key)))||[...value.knowledge,...value.audience].some(row=>!value.facts.some(fact=>fact.fact_id===row.fact_id)))ctx.addIssue({code:"custom",message:"series_story_state_identity"});
});
export const storyStateSnapshotSchema=z.object({schema_version:z.literal(1),content:storyStateContentSchema,digest:sha256Schema}).strict();
export type StoryStateSnapshotV1=z.infer<typeof storyStateSnapshotSchema>;
export const storyEvidenceSchema=z.discriminatedUnion("kind",[z.object({scene_id:id,kind:z.literal("utterance"),utterance_id:id,start:revision,end:revision,quote:text}).strict(),z.object({scene_id:id,kind:z.literal("action"),start:revision,end:revision,quote:text}).strict()]);
export const storyRequirementSchema=z.discriminatedUnion("kind",[z.object({kind:z.literal("fact"),fact_id:id,value:storyValueSchema}).strict(),z.object({kind:z.literal("knowledge"),entity_id:id,fact_id:id,value:storyValueSchema}).strict(),z.object({kind:z.literal("audience"),fact_id:id,revealed:z.boolean()}).strict()]);
export const storyChangeSchema=z.discriminatedUnion("kind",[
 z.object({kind:z.literal("fact"),fact_id:id,before:storyValueSchema,after:storyValueSchema,evidence:storyEvidenceSchema}).strict(),
 z.object({kind:z.literal("knowledge"),entity_id:id,fact_id:id,before:storyValueSchema,after:storyValueSchema,evidence:storyEvidenceSchema}).strict(),
 z.object({kind:z.literal("audience"),fact_id:id,before:z.boolean(),after:z.boolean(),evidence:storyEvidenceSchema}).strict(),
 z.object({kind:z.literal("entity"),entity_id:id,key:id,before:storyValueSchema,after:storyValueSchema,evidence:storyEvidenceSchema}).strict(),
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

export const seriesScriptProposalSchema=z.object({screenplay:screenplaySchema,requires:z.array(storyRequirementSchema).max(128),changes:z.array(storyChangeSchema).max(256)}).strict();
