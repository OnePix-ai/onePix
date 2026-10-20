import { nativeFileIdentitySchema } from "@onepix/domain";
import {z} from "zod";
import {sha256Schema,relativeArtifactPathSchema,taskSessionIdSchema,type CreationDocumentV2,type ArtifactRef} from "@onepix/domain";
const id=z.string().min(1).max(128);
export const creationSourceIdentitySchema=z.discriminatedUnion("kind",[
 z.object({kind:z.literal("native-file-id"),identity:nativeFileIdentitySchema}).strict(),
 z.object({kind:z.literal("unknown")}).strict(),
]);
export const creationSourceRefreshInputSchema=z.object({schema_version:z.literal(1),adoption_id:z.string().regex(/^adoption_[a-f0-9]{26}$/u),expected_revision:z.number().int().safe().min(0).max(Number.MAX_SAFE_INTEGER-1)}).strict();
export const creationSourceRefreshSchema=z.object({
 schema_version:z.literal(1),adoption_id:creationSourceRefreshInputSchema.shape.adoption_id,revision:z.number().int().safe().min(1),receipt_digest:sha256Schema,
 task_session_id:taskSessionIdSchema,work_id:id,document_revision:z.number().int().nonnegative(),action_id:id,action_digest:sha256Schema,request_digest:sha256Schema,grant_revision:z.number().int().nonnegative(),checked_at:z.iso.datetime(),
 affected_shots:z.array(id).max(256),status:z.enum(["unchanged","changed","missing","unresolved","permission-revoked"]),path:relativeArtifactPathSchema,sha256:sha256Schema.optional(),identity:creationSourceIdentitySchema.optional(),
 transitions:z.array(z.object({operation:z.enum(["move","trash","restore"]),operation_id:sha256Schema,binding_digest:sha256Schema,command_digest:sha256Schema,from:relativeArtifactPathSchema,to:relativeArtifactPathSchema,receipt_digest:sha256Schema}).strict()).max(32),
}).strict();
export type CreationSourceRefresh=z.infer<typeof creationSourceRefreshSchema>;
/** Derived from this work's exact content references; this is not a second timeline. */
export function creationSourceAffectedShots(document:CreationDocumentV2,artifact:ArtifactRef):string[]{
 if(document.work_kind!=="video")return[];
 const keys=new Set(document.artifacts.filter(v=>v.kind!=="text"&&v.content.id===artifact.id&&v.content.task_id===artifact.task_id&&v.content.digest===artifact.digest).map(v=>`${v.id}:${v.revision}`));
 const audioClips=document.audio_tracks.flatMap(track=>track.clips).filter(clip=>keys.has(`${clip.artifact.id}:${clip.artifact.revision}`));
 return document.shots.filter(shot=>[...shot.candidates,...(shot.selected_visual?[shot.selected_visual]:[])].some(ref=>keys.has(`${ref.id}:${ref.revision}`))||document.timeline.clips.some(clip=>clip.shot_id===shot.id&&(keys.has(`${clip.artifact.id}:${clip.artifact.revision}`)||audioClips.some(audio=>audio.start_frame<clip.start_frame+clip.duration_frames&&clip.start_frame<audio.start_frame+audio.duration_frames)))).map(shot=>shot.id);
}

/** Byte equality cannot establish file identity; old or unavailable identity stays unresolved. */
export function classifyCreationSourceBytes(original:{identity?:z.infer<typeof creationSourceIdentitySchema>|undefined;digest:string;byte_count:number},observed:{identity:z.infer<typeof creationSourceIdentitySchema>;digest:string;byte_count:number}):"unchanged"|"changed"|"unresolved"{
 const before=original.identity,after=observed.identity;
 if(!before||before.kind!=="native-file-id"||after.kind!=="native-file-id"||before.identity!==after.identity)return "unresolved";
 return original.digest===observed.digest&&original.byte_count===observed.byte_count?"unchanged":"changed";
}
