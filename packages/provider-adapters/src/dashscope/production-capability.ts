import { partnerDirectVideo, partnerForId, partnerMediaLimits } from "./partner-video.js";
import { happyWanProductionCapability } from "./happywan-production.js";
import { productionCapabilitySchema, type DirectVideoConfiguration } from "@onepix/model-ports";
import { dashScopeVideoProtocol } from "./catalog.js";
import { happyWanPrimeCanvases, happyWanVideoCanvases } from "./happywan.js";
import { dashScopeImageModelVersion, dashScopeQwenImage, dashScopeQwenImageMaxBytes } from "./schemas.js";
export const commonVideoCanvases = [
  [1920, 1080, "16:9", "1080P"],
  [1080, 1920, "9:16", "1080P"],
  [1280, 720, "16:9", "720P"],
  [720, 1280, "9:16", "720P"],
] as const;
const wan3Sizes = commonVideoCanvases.map(([width, height]) => ({ width, height }));

/** Standard can use reference media independently of the first-frame production route. */
export function dashScopeDirectVideo(protocol: string, prime: boolean, modelId: string): DirectVideoConfiguration | undefined {
  if (protocol === "dashscope-video-partner") return partnerDirectVideo(partnerForId(modelId)!);
  const wan3 = protocol === "dashscope-video-wan3";
  if (!wan3 && protocol !== "dashscope-video-happywan") return undefined;
  const canvases = prime ? happyWanPrimeCanvases : happyWanVideoCanvases;
  return {
    max_reference_images: wan3 ? 10 : 50,
    max_reference_videos: wan3 ? 5 : 10,
    max_reference_audio: wan3 ? 5 : 10,
    frames_and_references: "separate",
    last_frame_requires_first: wan3,
    audio_reference_requires_image: false,
    native_audio: true,
    default_generate_audio: true,
    output_sizes: wan3 ? wan3Sizes : canvases.map(({ width, height }) => ({ width, height })),
    min_duration_seconds: 2,
    max_duration_seconds: wan3 ? 30 : 45,
  };
}

/** Other accepted codec fields do not establish a characterized production route. */
export function dashScopeProductionCapability(modelId:string,version:string){
 const image = dashScopeQwenImage(modelId);
 if (image && version === dashScopeImageModelVersion(modelId)) {
   return productionCapabilitySchema.parse({
     schema_version: 1, mapping_version: "production-routes-1",
     adapter: { id: "dashscope-media", version: "1.0.0" }, model_id: modelId, model_version: version,
     capability: "image",
     routes: [{
       id: "reference-image", subjects: ["human", "animal", "object", "scene", "other"],
       inputs: [{
         role: "reference_image", min: 0, max: image.maxReferences,
         media_types: ["image/png", "image/jpeg", "image/webp", "image/gif"],
         max_bytes: dashScopeQwenImageMaxBytes, streaming: false,
       }],
       // Leave space for Base64 expansion and the prompt in the 64 MiB JSON transport.
       max_total_bytes: Math.min(image.maxReferences * dashScopeQwenImageMaxBytes, 47 * 1024 ** 2),
       reference_derivation: true, lip_sync: "none", duration_seconds: [],
     }],
   });
 }
 const route = dashScopeVideoProtocol(modelId);
 const partner = partnerForId(modelId);
 if (partner && route?.version === version && partner.roles.includes("first_frame")) {
   const image = partnerMediaLimits(partner, "image");
   return productionCapabilitySchema.parse({
     schema_version: 1, mapping_version: "production-routes-1",
     adapter: { id: "dashscope-media", version: "1.0.0" }, model_id: modelId, model_version: version,
     capability: "video", routes: [{
       id: "first-frame", subjects: ["human","animal","object","scene","other"],
       inputs: [{ role:"first_frame", min:1, max:1, media_types:[...image.mimeTypes], max_bytes:image.maxBytes, streaming:false }],
       max_total_bytes:image.maxBytes, output_sizes:partnerDirectVideo(partner).output_sizes,
       duration_parameter:"duration", duration_seconds:Array.from({length:partner.max - partner.min + 1},(_,i)=>partner.min + i),
       reference_derivation:false, lip_sync:"none",
     }],
   });
 }
 if (route?.protocol === "dashscope-video-wan3" && route.version === version) {
   return productionCapabilitySchema.parse({
     schema_version: 1, mapping_version: "production-routes-1",
     adapter: { id: "dashscope-media", version: "1.0.0" }, model_id: modelId, model_version: version,
     capability: "video",
     routes: [{
       id: "first-frame", subjects: ["human", "animal", "object", "scene", "other"],
       inputs: [{
         role: "first_frame", min: 1, max: 1, media_types: ["image/png", "image/jpeg", "image/webp", "image/bmp"],
         max_bytes: 20 * 1024 * 1024, streaming: false,
       }],
       max_total_bytes: 20 * 1024 * 1024, output_sizes: wan3Sizes,
       duration_parameter: "duration", duration_seconds: Array.from({ length: 29 }, (_, i) => i + 2),
       reference_derivation: false, lip_sync: "none",
     }],
   });
 }
 if (route?.protocol === "dashscope-video-happywan" && route.version === version) return happyWanProductionCapability({id: "dashscope-media", version: "1.0.0"}, modelId, version);
 if (route?.protocol !== "dashscope-video-wan-media" || route.version !== version) return undefined;
 const frame={role:"first_frame",min:1,max:1,media_types:["image/png","image/jpeg","image/webp"],max_bytes:16*1024*1024,streaming:false},base={reference_derivation:false,duration_parameter:"duration",max_total_bytes:32*1024*1024,duration_seconds:Array.from({length:14},(_,i)=>i+2)};
 return productionCapabilitySchema.parse({schema_version:1,mapping_version:"production-routes-1",adapter:{id:"dashscope-media",version:"1.0.0"},model_id:modelId,model_version:version,capability:"video",routes:[{...base,id:"first-frame",subjects:["human","animal","object","scene","other"],inputs:[frame],lip_sync:"none"},{...base,id:"first-frame-driving-audio",subjects:["human"],inputs:[frame,{role:"driving_audio",min:1,max:1,media_types:["audio/wav","audio/mpeg"],max_bytes:16*1024*1024,streaming:false}],lip_sync:"first-frame-driving-audio"}]});
}
