import { happyWanProductionCapability } from "../dashscope/happywan-production.js";
import {imageGenerationConstraintsSchema,productionCapabilitySchema,type ImageGenerationConstraints,type ModelDescriptor,type ProductionCapabilityV1} from "@onepix/model-ports";
import {canonicalProviderJson} from "../core/canonical-json.js";
import {listTokenPlanReviewedModelDescriptors} from "./catalog.js";

interface ProductionModel {capability:ProductionCapabilityV1;image_configuration?:ImageGenerationConstraints;}
const subjects=["human","animal","object","scene","other"] as const;
const mime=["image/png","image/jpeg","image/webp"];
const MiB=1024*1024;
const protocolIdentity=(model:ModelDescriptor)=>({adapter:model.adapter,provider_id:model.provider_id,model_id:model.model_id,version:model.version,capabilities:model.capabilities,input_modalities:model.input_modalities,output_modalities:model.output_modalities,parameter_schema:model.parameter_schema});

/** A retained protocol is characterized here; current settings never repair old descriptors. */
export function tokenPlanProductionModel(model:ModelDescriptor):ProductionModel|undefined{
 const reviewed=listTokenPlanReviewedModelDescriptors().find(row=>row.model_id===model.model_id);
 if(!model.verified||!reviewed||canonicalProviderJson(protocolIdentity(model))!==canonicalProviderJson(protocolIdentity(reviewed)))return undefined;
 if (model.model_id === "happywan") return {capability: happyWanProductionCapability(model.adapter, model.model_id, model.version)};
 const identity={schema_version:1 as const,mapping_version:"production-routes-1" as const,adapter:model.adapter,model_id:model.model_id,model_version:model.version};
 if(model.model_id==="wan3.0-video")return{capability:productionCapabilitySchema.parse({...identity,capability:"video",routes:[{id:"first-frame",output_sizes:[{width:1920,height:1080},{width:1080,height:1920},{width:1280,height:720},{width:720,height:1280}],subjects:[...subjects],inputs:[{role:"first_frame",min:1,max:1,media_types:mime,max_bytes:16*MiB,streaming:false}],max_total_bytes:16*MiB,reference_derivation:false,lip_sync:"none",duration_parameter:"duration",duration_seconds:Array.from({length:29},(_,index)=>index+2)}]})};
 const qwen=model.model_id==="qwen-image-3.0-pro",wan=model.model_id==="wan2.7-image"||model.model_id==="wan2.7-image-pro";
 if(!qwen&&!wan)return undefined;
 return{capability:productionCapabilitySchema.parse({...identity,capability:"image",routes:[{id:"reference-image",subjects:[...subjects],inputs:[{role:"reference_image",min:0,max:qwen?3:9,media_types:mime,max_bytes:(qwen?10:20)*MiB,streaming:false}],max_total_bytes:(qwen?30:40)*MiB,reference_derivation:true,lip_sync:"none",duration_seconds:[]}]}),
  image_configuration:imageGenerationConstraintsSchema.parse({schema_version:1,id:`token-plan.${model.model_id}`,version:model.version,dimensions:{kind:"range",multiple:16,min_edge:240,max_edge:8000,min_pixels:768*768,max_pixels:2048*2048,max_aspect_ratio:8}})};
}
