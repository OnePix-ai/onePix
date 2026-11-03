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
