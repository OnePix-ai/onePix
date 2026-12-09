import { productionCapabilitySchema, type AdapterIdentity } from "@onepix/model-ports";
import { happyWanVideoCanvases } from "./happywan.js";

export function happyWanProductionCapability(adapter: AdapterIdentity, modelId: string, version: string) {
  return productionCapabilitySchema.parse({
    schema_version: 1,
    mapping_version: "production-routes-1",
    adapter,
    model_id: modelId,
    model_version: version,
    capability: "video",
    routes: [{
      id: "first-frame",
      subjects: ["human", "animal", "object", "scene", "other"],
      inputs: [{
        role: "first_frame", min: 1, max: 1, media_types: ["image/png", "image/jpeg", "image/webp", "image/bmp", "image/gif", "image/heic", "image/heif", "image/tiff"],
        max_bytes: 30 * 1024 * 1024, streaming: false,
      }],
      max_total_bytes: 30 * 1024 * 1024,
      output_sizes: happyWanVideoCanvases.map(({width, height}) => ({width, height})),
      duration_parameter: "duration",
      duration_seconds: Array.from({length: 44}, (_, i) => i + 2),
      reference_derivation: false,
      lip_sync: "none",
    }],
  });
}
