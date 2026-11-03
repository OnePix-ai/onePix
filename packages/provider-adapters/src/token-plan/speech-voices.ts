import {z} from "zod";
import type {ModelDescriptor} from "@onepix/model-ports";
/** Official system voices; the Token Plan guide's longanhuan value is a default.
 * Uncharacterized models keep their existing baseline instead of inheriting
 * another model's voice inventory.
 * https://help.aliyun.com/en/model-studio/qwen-audio-tts-voice-list
 */
export function tokenPlanSpeechVoiceIds(modelId:string):readonly string[]{
  return modelId==="qwen-audio-3.0-tts-plus"
    ? ["longanhuan_v3.6","longanlingxin","longanlufeng"]
    : ["longanhuan_v3.6"];
}

/** Mutable settings normalize current choices; a retained descriptor remains the runtime authority. */
const retainedVoiceSchema=z.object({properties:z.object({voice:z.object({enum:z.array(z.string()).min(1).max(10000)})})});
export function retainedTokenPlanSpeechVoiceIds(model:ModelDescriptor):readonly string[]{
 const retained=retainedVoiceSchema.safeParse(model.parameter_schema);
 if(!retained.success)return [];
 return tokenPlanSpeechVoiceIds(model.model_id).filter(id=>retained.data.properties.voice.enum.includes(id));
}
