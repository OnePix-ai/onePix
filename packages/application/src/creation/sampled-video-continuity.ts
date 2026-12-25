import {z} from "zod";
import {creationContinuitySchema,type VideoCreationDocumentV2} from "@onepix/domain";

const index=z.number().int().min(0).max(11),indices=z.array(index).max(12).refine(rows=>new Set(rows).size===rows.length,"analysis_sample_duplicate");
const {visual_inputs:_visualInputs,...fields}=creationContinuitySchema.shape.requirements.unwrap().element.shape;
const requirement=z.object({...fields,sample_indices:indices,uncovered_shot_ids:z.array(z.string().min(1).max(128)).max(64)}).strict();
export const sampledVideoContinuityObservationSchema=z.object({requirement_id:z.string().min(1).max(128),dimension:z.enum(["identity-age","clothing","scene","style"]),status:z.enum(["consistent","concern","unavailable"]),sample_indices:indices,explanation:z.string().min(1).max(2048)}).strict();
export const sampledVideoContinuitySchema=z.object({policy_version:z.literal("sampled-continuity-v1"),requirements:z.array(requirement).max(64),observations:z.array(sampledVideoContinuityObservationSchema).max(128)}).strict();
const transitionFields={cut_frame:z.number().int().positive(),status:z.enum(["consistent","concern","unavailable"]),explanation:z.string().min(1).max(2048)};
export const sampledVideoTransitionSchema=z.object({...transitionFields,left_shot_id:z.string().min(1).max(128),right_shot_id:z.string().min(1).max(128),left_sample:index,right_sample:index}).strict();
const modelContinuityRows=z.array(z.unknown()).max(128);
export const sampledVideoComparisonSchema = z.object({
 comparison_index:z.number().int().min(0).max(2),
 status:z.enum(["prefer-primary","prefer-candidate","tie","unavailable"]),
 primary_indices:indices,candidate_indices:indices,
 explanation:z.string().min(1).max(1024),
}).strict();
export const sampledVideoJointObservationSchema=z.object({
 comparisons:z.array(sampledVideoComparisonSchema).max(3).optional(),
 frames:z.array(z.object({sample_index:z.number().int().min(0).max(15),description:z.string().min(1).max(1024)}).strict()).min(1).max(16),
 continuity:modelContinuityRows.default([]),
 transitions:z.array(z.object(transitionFields).strict()).max(6).optional(),
}).strict();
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
export function createSampledVideoContinuity(document:VideoCreationDocumentV2,frames:readonly Sample[],raw:unknown,describedFrames?:ReadonlySet<number>){
 const requirements=sampledVideoContinuityRequirements(document,frames);
 const dimensions={character:["identity-age","clothing"],appearance:["clothing"],scene:["scene"],style:["style"]} as const;
 const expected=new Map(requirements.flatMap(row=>dimensions[row.kind].map(dimension=>[`${row.id}:${dimension}`,{row,dimension}] as const)));
 const seen=new Set<string>(),accepted=new Map<string,z.infer<typeof sampledVideoContinuityObservationSchema>>();
 for(const candidate of modelContinuityRows.parse(raw)){
  const parsed=sampledVideoContinuityObservationSchema.safeParse(candidate);
  if(!parsed.success)continue;
  const observed=parsed.data,key=`${observed.requirement_id}:${observed.dimension}` as const;
  const match=expected.get(key);
  if(!match)continue;
  if(seen.has(key)){accepted.delete(key);continue;}
  seen.add(key);
  const citesUnverifiedSample=observed.sample_indices.some(index=>
   !match.row.sample_indices.includes(index)||describedFrames&&!describedFrames.has(index));
  if(citesUnverifiedSample||observed.status!=="unavailable"&&!observed.sample_indices.length)continue;
  if(observed.status==="consistent"&&match.row.shot_ids.some(id=>
   !observed.sample_indices.some(index=>sampledVideoShotId(document,frames[index]!)===id)))continue;
  accepted.set(key,observed);
 }
 // Preserve the original ordering of complete evidence when verifying retained results.
 const observations=accepted.size===expected.size?[...accepted.values()]:[...expected].map(([key,{row,dimension}])=>accepted.get(key)??{
  requirement_id:row.id,dimension,status:"unavailable" as const,sample_indices:[],explanation:"No valid sampled observation was returned for this requirement and dimension.",
 });
 return sampledVideoContinuitySchema.parse({policy_version:"sampled-continuity-v1",requirements,observations});
}
