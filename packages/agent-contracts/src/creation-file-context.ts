import { creationFileByteLimit, happyWanLocalMedia } from "@onepix/domain";
import { z } from "zod";
import {artifactRefSchema,artifactRecordSchema,resourceRefSchema,taskAgentFileReferenceSchema,sha256Schema} from "@onepix/domain";
import {workspaceRelativePathSchema} from "./workspace.js";
export const creationFileContextSchema=z.object({
 schema_version:z.literal(1),reference:taskAgentFileReferenceSchema,resource:resourceRefSchema,materialization_digest:sha256Schema,
 media_type:z.string().min(1).max(128),byte_count:z.number().int().nonnegative().max(happyWanLocalMedia.video.maxBytes),
 text:z.object({content:z.string().refine(value=>new TextEncoder().encode(value).length<=262144),truncated:z.boolean(),content_bytes:z.number().int().nonnegative().max(262144),total_bytes:z.number().int().nonnegative().max(262144)}).strict().optional(),
 media:z.object({artifact:artifactRefSchema,record:artifactRecordSchema,assessment:z.literal("unassessed")}).strict().optional(),
 directory:z.object({relative_path:z.union([z.literal(""),workspaceRelativePathSchema])}).strict().optional(),
}).strict().superRefine((value,context)=>{
 if (value.byte_count > creationFileByteLimit(value.media_type)) context.addIssue({code:"custom",path:["byte_count"],message:"Selected file exceeds its byte limit"});
 if(value.resource.digest!==value.reference.digest||(value.reference.kind==="directory"?(!value.directory||!!value.text||!!value.media):value.reference.kind==="text"?(!value.text||!!value.media||!!value.directory):(!value.media||!!value.text||!!value.directory)))context.addIssue({code:"custom",message:"file_context_identity_mismatch"});
 if(value.media&&(value.media.artifact.digest!==value.resource.digest||value.media.artifact.task_id!==value.resource.task_id||value.media.artifact.kind!==value.reference.kind||value.media.record.task_id!==value.resource.task_id||value.media.record.sha256!==value.resource.digest||value.media.record.size!==value.byte_count))context.addIssue({code:"custom",message:"file_context_media_mismatch"});
 if(value.text&&(value.text.content_bytes!==new TextEncoder().encode(value.text.content).length||value.text.total_bytes!==value.byte_count||value.text.truncated!==(value.text.content_bytes<value.text.total_bytes)))context.addIssue({code:"custom",message:"file_context_text_mismatch"});
});
export const creationFileContextsSchema=z.array(creationFileContextSchema).max(24).refine(values=>new Set(values.map(value=>value.reference.id)).size===values.length&&values.reduce((bytes,value)=>bytes+(value.text?.content_bytes??0),0)<=128*1024,"File context exceeds exact-selection or byte limits");
export type CreationFileContext=z.infer<typeof creationFileContextSchema>;
