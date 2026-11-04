import {productionCapabilitySchema,type ModelDescriptor,type ProductionCapabilityV1} from "@onepix/model-ports";
import {canonicalProviderJson} from "../core/canonical-json.js";
import {waveSpeedModels} from "./catalog.js";

/** Characterizes the public request protocol, without certifying generated performance. */
export function waveSpeedProductionCapability(model:ModelDescriptor):ProductionCapabilityV1|undefined {
 const reviewed=waveSpeedModels().find(row=>row.model_id===model.model_id);
 if(!model.verified||!reviewed||canonicalProviderJson(model)!==canonicalProviderJson(reviewed))return undefined;
 const maxSeconds=model.model_id==="wavespeed-ai/longcat-avatar-1.5/multi"?64:120;
 return productionCapabilitySchema.parse({schema_version:1,mapping_version:"production-routes-1",adapter:model.adapter,model_id:model.model_id,model_version:model.version,capability:"video",routes:[{
  id:"first-frame-dual-driving-audio",subjects:["human"],
  inputs:[{role:"first_frame",min:1,max:1,media_types:["image/png","image/jpeg","image/webp"],max_bytes:20*1024*1024,streaming:false},...(["driving_audio_left","driving_audio_right"] as const).map(role=>({role,min:1,max:1,media_types:["audio/wav"],max_bytes:20*1024*1024,streaming:false}))],
  max_total_bytes:60*1024*1024,reference_derivation:false,lip_sync:"first-frame-dual-driving-audio",duration_parameter:"duration_seconds",duration_seconds:Array.from({length:maxSeconds},(_,i)=>i+1),
  dialogue_mapping:{schema_version:1,provider_order:"meanwhile",target:"reference-image-left-right",required_instances:2,max_simultaneous_speakers:1,official_subjects:["human"],native_fps:"unknown",quality:"not-assessed"}
 }]});
}
