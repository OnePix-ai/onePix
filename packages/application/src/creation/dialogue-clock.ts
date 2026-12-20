import {compositionClockFits,compositionPlanningLimits} from "./composition-capacity.js";
import {z} from "zod";
import {dialogueAudioBindingSchema,outputSpecSchema,productionIdSchema,framesToSamplesCeil} from "@onepix/domain";
const frame=z.number().int().safe().nonnegative().max(3600);
const shotDecisions={
 native_audio:z.literal(true).optional(),
 padding:z.object({lead_frames:frame.max(300),tail_frames:frame.max(300)}).strict().optional(),
 subtitle_only_utterance_id:productionIdSchema.optional(),
};
export const dialogueClockInputSchema=z.object({schema_version:z.literal(1),output:outputSpecSchema,lead_frames:frame,tail_frames:frame,shots:z.array(z.object({shot_id:productionIdSchema,duration_frames:frame.optional(),duration_policy:z.enum(["auto","explicit","locked"]),utterance_ids:z.array(productionIdSchema).max(64),...shotDecisions}).strict()).min(1).max(128),dialogue:z.array(dialogueAudioBindingSchema).max(1024)}).strict();
export const dialogueClockSchema=z.object({schema_version:z.literal(2),policy_version:z.literal("dialogue-measured-clock-2"),output:outputSpecSchema,lead_frames:frame,tail_frames:frame,shots:z.array(z.object({shot_id:productionIdSchema,start_frame:z.number().int().nonnegative().max(compositionPlanningLimits.maxFrames),duration_frames:frame.min(1),utterance_ids:z.array(productionIdSchema).max(64),leading_samples:z.number().int().safe().nonnegative(),driving_samples:z.number().int().safe().nonnegative(),...shotDecisions}).strict()).min(1).max(128),placements:z.array(z.object({utterance_id:productionIdSchema,shot_id:productionIdSchema,canonical_audio:dialogueAudioBindingSchema.shape.canonical_audio,start_frame:z.number().int().nonnegative().max(compositionPlanningLimits.maxFrames),duration_frames:frame.min(1),source_in_frame:z.literal(0),offset_frames:frame,start_sample:z.number().int().safe().nonnegative(),duration_samples:z.number().int().safe().positive(),offset_samples:z.number().int().safe().nonnegative()}).strict()).max(1024)}).strict();
export type DialogueClockInputV1=z.input<typeof dialogueClockInputSchema>;
export type DialogueClockV2=z.infer<typeof dialogueClockSchema>;
/** Audio is the measured authority; this never applies Standard's visual looping/timing policy. */
export function deriveDialogueClock(raw:unknown){
 const input=dialogueClockInputSchema.parse(raw),fps=input.output.fps,bindings=new Map(input.dialogue.map(line=>[line.utterance_id,line])),used=new Set<string>(),tasks=new Set(input.dialogue.map(line=>line.canonical_audio.task_id));
 if(tasks.size>1||input.dialogue.some(line=>line.generation_receipt.task_id!==line.canonical_audio.task_id||line.voice.reference_audio&&line.voice.reference_audio.task_id!==line.canonical_audio.task_id))throw Error("dialogue_clock_scope");
 if(bindings.size!==input.dialogue.length||new Set(input.shots.map(shot=>shot.shot_id)).size!==input.shots.length)throw Error("dialogue_clock_utterance_identity");
 if(input.dialogue.some(line=>line.measurement.sample_rate!==48000||line.measurement.channels!==1))throw Error("dialogue_clock_canonical_audio_required");
 const sampleFrameFloor=(samples:number)=>Number(BigInt(samples)*BigInt(fps.numerator)/(48000n*BigInt(fps.denominator)));
 let start=0;const placements:{utterance_id:string;shot_id:string;canonical_audio:z.infer<typeof dialogueAudioBindingSchema>["canonical_audio"];start_frame:number;duration_frames:number;source_in_frame:0;offset_frames:number;start_sample:number;duration_samples:number;offset_samples:number}[]=[];
 const shots=input.shots.map(shot=>{
  const subtitle=shot.subtitle_only_utterance_id;
  if(shot.native_audio&&(subtitle||shot.padding||!shot.duration_frames||shot.duration_frames<shot.utterance_ids.length))throw Error("dialogue_clock_original_scope");
  if(subtitle&&(shot.utterance_ids.length!==1||shot.utterance_ids[0]!==subtitle||shot.duration_policy==="auto"||
    bindings.has(subtitle)||shot.padding))throw Error("dialogue_clock_subtitle_only_scope");
  if(shot.padding&&(shot.duration_policy==="auto"||!shot.utterance_ids.length))throw Error("dialogue_clock_padding_scope");
  const lead=shot.padding?.lead_frames??input.lead_frames,tail=shot.padding?.tail_frames??input.tail_frames;
  const shotStartSample=framesToSamplesCeil(start,48000,fps),speechStartSample=framesToSamplesCeil(start+lead,48000,fps);
  let speechSamples=0;
  for(const id of shot.utterance_ids){
   if(used.has(id))throw Error("dialogue_clock_utterance_missing_or_duplicate");
   used.add(id);
   if(shot.native_audio||id===subtitle)continue;
   const line=bindings.get(id);
   if(!line)throw Error("dialogue_clock_utterance_missing_or_duplicate");
   bindings.delete(id);
   const startSample=speechStartSample+speechSamples,durationSamples=line.measurement.samples,startFrame=sampleFrameFloor(startSample),endFrame=sampleFrameFloor(startSample+durationSamples-1)+1;
   placements.push({utterance_id:id,shot_id:shot.shot_id,canonical_audio:line.canonical_audio,start_frame:startFrame,duration_frames:endFrame-startFrame,source_in_frame:0,offset_frames:startFrame-start,start_sample:startSample,duration_samples:durationSamples,offset_samples:startSample-shotStartSample});
   speechSamples+=durationSamples;if(!Number.isSafeInteger(speechSamples))throw Error("dialogue_clock_capacity");
  }
  const speechEndFrame=speechSamples?sampleFrameFloor(speechStartSample+speechSamples-1)+1:start;
  const minimum=speechSamples?speechEndFrame-start+tail:1;
  if(shot.duration_policy!=="auto"&&(shot.duration_frames===undefined||shot.duration_frames<minimum))throw Error("dialogue_clock_duration_conflict");
  const duration=Math.max(minimum,shot.duration_frames??0);if(duration>3600)throw Error("dialogue_clock_capacity");
  const result={shot_id:shot.shot_id,start_frame:start,duration_frames:duration,utterance_ids:shot.utterance_ids,
   leading_samples:speechSamples?speechStartSample-shotStartSample:0,
   driving_samples:speechSamples?framesToSamplesCeil(start+duration,48000,fps)-shotStartSample:0,
   ...(shot.native_audio?{native_audio:true}:{}),...(shot.padding?{padding:shot.padding}:{}),...(subtitle?{subtitle_only_utterance_id:subtitle}:{})};
  start+=duration;
  return result;
 });
 if(!compositionClockFits(start,fps))throw Error("dialogue_clock_capacity");
 if(bindings.size)throw Error("dialogue_clock_utterance_unused");
 return dialogueClockSchema.parse({schema_version:2,policy_version:"dialogue-measured-clock-2",lead_frames:input.lead_frames,tail_frames:input.tail_frames,output:outputSpecSchema.parse({...input.output,duration_frames:start}),shots,placements});
}
