import {speechConfigurationSchema,type ModelDescriptor,type SafeProviderProfileV4,type SpeechConfiguration} from "@onepix/model-ports";
import type {DirectTtsProtocolBinding} from "./binding.js";
import {initialCatalog} from "./voice-catalog.js";

/** Derive retained choices from the same provider binding as its voice catalogue. */
export function retainedSpeechConfiguration(profile:SafeProviderProfileV4,model:ModelDescriptor,binding:DirectTtsProtocolBinding):SpeechConfiguration {
 const voices=initialCatalog(profile,model,binding);
 const speed=binding.request_codec==="gemini-tts"||binding.request_codec==="mimo-audio-chat"||binding.request_codec==="dashscope-token-plan-binary"?{min:1,max:1}:binding.request_codec==="elevenlabs"?{min:0.7,max:1.2}:{min:0.5,max:2};
 return speechConfigurationSchema.parse({voice_ids:voices.catalog?.voices.map(voice=>voice.voice_id)??null,custom_voice_id_allowed:voices.custom_voice_id_allowed,speed,reference_audio:false});
}
