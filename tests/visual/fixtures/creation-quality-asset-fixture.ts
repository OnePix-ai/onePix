import {createAssetBasedInput,type CapabilitySelection} from "@onepix/application";
import type {ResourceRef,TemplateBundleRef} from "@onepix/domain";
export function assetContinuityInput(sources:readonly ResourceRef[],text:CapabilitySelection,video:CapabilitySelection,speech:CapabilitySelection,bundle:TemplateBundleRef){
 if(sources.length!==2)throw Error("Exactly two owned sources required");
 return createAssetBasedInput({schema_version:2,title:"晨光",intent:"Two connected scenes",assets:sources.map((resource,index)=>({display_name:`candidate-${index?"b":"a"}.png`,resource,kind:"image" as const})),analysis_selection:text,text_selection:text,speech:{mode:speech.workflow_id?"workflow":"direct",selection:speech,voice_id:"quality-voice",speed:1},animation:{mode:"provider",selection:video,parameters:{use_narration_audio_as_driving_audio:true}},authoring:{schema_version:1,narration:true,visual_kind:"video",output:{schema_version:1,width:320,height:568,fps:{numerator:30,denominator:1},duration_frames:120,duration_tolerance_frames:0},shots:sources.map((source,index)=>({id:`shot_asset_${index}`,visual_kind:"video" as const,source,duration_frames:60,animation:{mode:"provider" as const,selection:video,parameters:{use_narration_audio_as_driving_audio:true},reference:index?"previous_tail" as const:"source" as const}}))}},{defaultTemplate:bundle});
}
/** Controlled external speech response: real mono PCM, one original part per call. */
export function pcmFixture(seconds:number,frequency:number):Buffer {
 const samples=Math.round(seconds*48000),bytes=Buffer.alloc(44+samples*2);bytes.write("RIFF",0);bytes.writeUInt32LE(bytes.length-8,4);bytes.write("WAVEfmt ",8);bytes.writeUInt32LE(16,16);bytes.writeUInt16LE(1,20);bytes.writeUInt16LE(1,22);bytes.writeUInt32LE(48000,24);bytes.writeUInt32LE(96000,28);bytes.writeUInt16LE(2,32);bytes.writeUInt16LE(16,34);bytes.write("data",36);bytes.writeUInt32LE(samples*2,40);
 for(let i=0;i<samples;i++)bytes.writeInt16LE(Math.round(Math.sin(i/48000*Math.PI*2*frequency)*1200),44+i*2);return bytes;
}
