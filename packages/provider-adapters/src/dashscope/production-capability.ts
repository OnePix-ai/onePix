import { happyWanProductionCapability } from "./happywan-production.js";
import {productionCapabilitySchema} from "@onepix/model-ports";
import { dashScopeVideoProtocol } from "./catalog.js";
/** Other accepted codec fields do not establish a characterized production route. */
export function dashScopeProductionCapability(modelId:string,version:string){
 const route = dashScopeVideoProtocol(modelId);
 if (route?.protocol === "dashscope-video-happywan" && route.version === version) return happyWanProductionCapability({id: "dashscope-media", version: "1.0.0"}, modelId, version);
 if (route?.protocol !== "dashscope-video-wan-media" || route.version !== version) return undefined;
 const frame={role:"first_frame",min:1,max:1,media_types:["image/png","image/jpeg","image/webp"],max_bytes:16*1024*1024,streaming:false},base={reference_derivation:false,duration_parameter:"duration",max_total_bytes:32*1024*1024,duration_seconds:Array.from({length:14},(_,i)=>i+2)};
 return productionCapabilitySchema.parse({schema_version:1,mapping_version:"production-routes-1",adapter:{id:"dashscope-media",version:"1.0.0"},model_id:modelId,model_version:version,capability:"video",routes:[{...base,id:"first-frame",subjects:["human","animal","object","scene","other"],inputs:[frame],lip_sync:"none"},{...base,id:"first-frame-driving-audio",subjects:["human"],inputs:[frame,{role:"driving_audio",min:1,max:1,media_types:["audio/wav","audio/mpeg"],max_bytes:16*1024*1024,streaming:false}],lip_sync:"first-frame-driving-audio"}]});
}
