import {z} from "zod";
import {voiceIdSchema} from "./voice.js";
/** Capabilities from the retained registration, never a fresh settings/catalog lookup. */
export const speechConfigurationSchema=z.object({
 voice_ids:z.array(voiceIdSchema).max(10000).nullable(),custom_voice_id_allowed:z.boolean(),
 speed:z.object({min:z.number().finite().min(0.5).max(2),max:z.number().finite().min(0.5).max(2)}).strict(),
 reference_audio:z.boolean(),
}).strict().superRefine((value,ctx)=>{if(value.speed.min>value.speed.max||value.voice_ids&&new Set(value.voice_ids).size!==value.voice_ids.length||value.voice_ids===null&&value.custom_voice_id_allowed)ctx.addIssue({code:"custom",message:"Invalid retained speech configuration"});});
export type SpeechConfiguration=z.infer<typeof speechConfigurationSchema>;
