import {z} from "zod";
import {dialogueAudioBindingSchema,outputSpecSchema,productionIdSchema,samplesToFramesCeil,framesToSamplesCeil} from "@onepix/domain";
const frame=z.number().int().safe().nonnegative().max(3600);
export const dialogueClockInputSchema=z.object({schema_version:z.literal(1),output:outputSpecSchema,lead_frames:frame,tail_frames:frame,shots:z.array(z.object({shot_id:productionIdSchema,duration_frames:frame.optional(),duration_policy:z.enum(["auto","explicit","locked"]),utterance_ids:z.array(productionIdSchema).max(64)}).strict()).min(1).max(128),dialogue:z.array(dialogueAudioBindingSchema).max(1024)}).strict();
export const dialogueClockSchema=z.object({schema_version:z.literal(1),policy_version:z.literal("dialogue-measured-clock-1"),output:outputSpecSchema,lead_frames:frame,tail_frames:frame,shots:z.array(z.object({shot_id:productionIdSchema,start_frame:frame,duration_frames:frame.min(1),utterance_ids:z.array(productionIdSchema).max(64),leading_samples:z.number().int().safe().nonnegative(),driving_samples:z.number().int().safe().nonnegative()}).strict()).min(1).max(128),placements:z.array(z.object({utterance_id:productionIdSchema,shot_id:productionIdSchema,canonical_audio:dialogueAudioBindingSchema.shape.canonical_audio,start_frame:frame,duration_frames:frame.min(1),source_in_frame:z.literal(0),offset_frames:frame}).strict()).max(1024)}).strict();
export type DialogueClockInputV1=z.input<typeof dialogueClockInputSchema>;
export type DialogueClockV1=z.infer<typeof dialogueClockSchema>;
/** Audio is the measured authority; this never applies Standard's visual looping/timing policy. */
export function deriveDialogueClock(raw:unknown){
 const input=dialogueClockInputSchema.parse(raw),fps=input.output.fps,bindings=new Map(input.dialogue.map(line=>[line.utterance_id,line])),used=new Set<string>(),tasks=new Set(input.dialogue.map(line=>line.canonical_audio.task_id));
 if(tasks.size>1||input.dialogue.some(line=>line.generation_receipt.task_id!==line.canonical_audio.task_id||line.voice.reference_audio&&line.voice.reference_audio.task_id!==line.canonical_audio.task_id))throw Error("dialogue_clock_scope");
 if(bindings.size!==input.dialogue.length||new Set(input.shots.map(shot=>shot.shot_id)).size!==input.shots.length)throw Error("dialogue_clock_utterance_identity");
 let start=0;const placements:{utterance_id:string;shot_id:string;canonical_audio:z.infer<typeof dialogueAudioBindingSchema>["canonical_audio"];start_frame:number;duration_frames:number;source_in_frame:0;offset_frames:number}[]=[];
 const shots=input.shots.map(shot=>{
  let speechFrames=0;for(const id of shot.utterance_ids){const line=bindings.get(id);if(!line||used.has(id))throw Error("dialogue_clock_utterance_missing_or_duplicate");used.add(id);const duration=samplesToFramesCeil(line.measurement.samples,line.measurement.sample_rate,fps),offset=input.lead_frames+speechFrames;placements.push({utterance_id:id,shot_id:shot.shot_id,canonical_audio:line.canonical_audio,start_frame:start+offset,duration_frames:duration,source_in_frame:0,offset_frames:offset});speechFrames+=duration;}
  const minimum=shot.utterance_ids.length?input.lead_frames+speechFrames+input.tail_frames:1;
  if(shot.duration_policy!=="auto"&&(shot.duration_frames===undefined||shot.duration_frames<minimum))throw Error("dialogue_clock_duration_conflict");
  const duration=Math.max(minimum,shot.duration_frames??0);if(duration>3600)throw Error("dialogue_clock_capacity");
  const result={shot_id:shot.shot_id,start_frame:start,duration_frames:duration,utterance_ids:shot.utterance_ids,leading_samples:shot.utterance_ids.length?framesToSamplesCeil(start+input.lead_frames,48000,fps)-framesToSamplesCeil(start,48000,fps):0,driving_samples:shot.utterance_ids.length?framesToSamplesCeil(start+duration,48000,fps)-framesToSamplesCeil(start,48000,fps):0};start+=duration;return result;
 });
 if(used.size!==bindings.size)throw Error("dialogue_clock_utterance_unused");
 return dialogueClockSchema.parse({schema_version:1,policy_version:"dialogue-measured-clock-1",lead_frames:input.lead_frames,tail_frames:input.tail_frames,output:outputSpecSchema.parse({...input.output,duration_frames:start}),shots,placements});
}
