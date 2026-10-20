import {productionCapabilitySchema} from "@onepix/model-ports";
/** Other accepted codec fields do not establish a characterized production route. */
export function dashScopeProductionCapability(modelId:string,version:string){
 if(modelId!=="wan2.7-i2v-2026-04-25"||version!=="2026-04-25")return undefined;
 const frame={role:"first_frame",min:1,max:1,media_types:["image/png","image/jpeg","image/webp"],max_bytes:16*1024*1024,streaming:false},base={reference_derivation:false,duration_parameter:"duration",max_total_bytes:32*1024*1024,duration_seconds:Array.from({length:14},(_,i)=>i+2)};
 return productionCapabilitySchema.parse({schema_version:1,mapping_version:"production-routes-1",adapter:{id:"dashscope-media",version:"1.0.0"},model_id:modelId,model_version:version,capability:"video",routes:[{...base,id:"first-frame",subjects:["human","animal","object","scene","other"],inputs:[frame],lip_sync:"none"},{...base,id:"first-frame-driving-audio",subjects:["human"],inputs:[frame,{role:"driving_audio",min:1,max:1,media_types:["audio/wav","audio/mpeg"],max_bytes:16*1024*1024,streaming:false}],lip_sync:"first-frame-driving-audio"}]});
}
