import {z} from "zod";
import {creationContinuitySchema,type VideoCreationDocumentV2} from "@onepix/domain";

const index=z.number().int().min(0).max(11),indices=z.array(index).max(12).refine(rows=>new Set(rows).size===rows.length,"analysis_sample_duplicate");
const {visual_inputs:_visualInputs,...fields}=creationContinuitySchema.shape.requirements.unwrap().element.shape;
const requirement=z.object({...fields,sample_indices:indices,uncovered_shot_ids:z.array(z.string().min(1).max(128)).max(64)}).strict();
export const sampledVideoContinuityObservationSchema=z.object({requirement_id:z.string().min(1).max(128),dimension:z.enum(["identity-age","clothing","scene","style"]),status:z.enum(["consistent","concern","unavailable"]),sample_indices:indices,explanation:z.string().min(1).max(2048)}).strict();
export const sampledVideoContinuitySchema=z.object({policy_version:z.literal("sampled-continuity-v1"),requirements:z.array(requirement).max(64),observations:z.array(sampledVideoContinuityObservationSchema).max(128)}).strict();
const transitionFields={cut_frame:z.number().int().positive(),status:z.enum(["consistent","concern","unavailable"]),explanation:z.string().min(1).max(2048)};
export const sampledVideoTransitionSchema=z.object({...transitionFields,left_shot_id:z.string().min(1).max(128),right_shot_id:z.string().min(1).max(128),left_sample:index,right_sample:index}).strict();
export const sampledVideoJointObservationSchema=z.object({frames:z.array(z.object({sample_index:index,description:z.string().min(1).max(1024)}).strict()).min(1).max(12),continuity:z.array(sampledVideoContinuityObservationSchema).max(128),transitions:z.array(z.object(transitionFields).strict()).max(6).optional()}).strict();
type Sample=Readonly<{frame_index:number}>;
export function sampledVideoShotId(document:VideoCreationDocumentV2,frame:Sample){
 const authored=document.brief.output.fps,delivery=document.delivery_fps;
 // The delivery filter emits the authored frame covering each delivery timestamp.
 const authoredFrame=delivery?Number(BigInt(frame.frame_index)*BigInt(delivery.denominator)*BigInt(authored.numerator)/(BigInt(delivery.numerator)*BigInt(authored.denominator))):frame.frame_index;
 return document.timeline.clips.find(clip=>authoredFrame>=clip.start_frame&&authoredFrame<clip.start_frame+clip.duration_frames)?.shot_id;
}
export function sampledVideoContinuityRequirements(document:VideoCreationDocumentV2,frames:readonly Sample[]){
 return(document.continuity?.requirements??[]).map(({visual_inputs:_inputs,...row})=>({...row,sample_indices:frames.flatMap((frame,index)=>row.shot_ids.includes(sampledVideoShotId(document,frame)??"")?[index]:[]),uncovered_shot_ids:row.shot_ids.filter(id=>!frames.some(frame=>sampledVideoShotId(document,frame)===id))}));
}
/** The host owns scopes and frame identities. Model output can only describe those exact samples. */
export function createSampledVideoContinuity(document:VideoCreationDocumentV2,frames:readonly Sample[],raw:unknown){
 const requirements=sampledVideoContinuityRequirements(document,frames),observations=z.array(sampledVideoContinuityObservationSchema).max(128).parse(raw),expected=requirements.flatMap(row=>(row.kind==="character"?["identity-age","clothing"]:row.kind==="appearance"?["clothing"]:[row.kind]).map(dimension=>({row,dimension}))),seen=new Set<string>();
 if(observations.length!==expected.length)throw Error("analysis_continuity_observation_count");
 for(const observed of observations){
  const key=`${observed.requirement_id}:${observed.dimension}`,match=expected.find(value=>value.row.id===observed.requirement_id&&value.dimension===observed.dimension);
  if(!match||seen.has(key)||observed.sample_indices.some(index=>!match.row.sample_indices.includes(index))||observed.status!=="unavailable"&&!observed.sample_indices.length)throw Error("analysis_continuity_observation_mismatch");
  if(observed.status==="consistent"&&(match.row.uncovered_shot_ids.length||match.row.shot_ids.some(id=>!observed.sample_indices.some(index=>sampledVideoShotId(document,frames[index]!)===id))))throw Error("analysis_continuity_positive_coverage_missing");
  seen.add(key);
 }
 return sampledVideoContinuitySchema.parse({policy_version:"sampled-continuity-v1",requirements,observations});
}
