import {
  imageGenerationConstraintsSchema, productionCapabilitySchema,
  type ImageGenerationConstraints, type ProductionCapabilityV1,
} from "@onepix/model-ports";
import type { DirectMediaModelBinding } from "../direct-media/model-binding.js";
import { MAX_PROVIDER_MEDIA_DATA_URL_DECODED_BYTES, MAX_PROVIDER_MEDIA_JSON_BODY_BYTES } from "../node/media-http-transport.js";
import { agentPlanImageDimensions, agentPlanImageInputLimit, agentPlanManualImageInputLimit } from "./image-contracts.js";
import { agentPlanVideoDurations, agentPlanVideoModelDefinition, agentPlanVideoProductionOutputs } from "./video-contracts.js";

type ProductionModel = { capability: ProductionCapabilityV1; image_configuration?: ImageGenerationConstraints };
const mediaTypes = ["image/png", "image/jpeg", "image/webp"];
const subjects = ["animal", "object", "scene", "other"] as const;
const maxMediaBytes = MAX_PROVIDER_MEDIA_DATA_URL_DECODED_BYTES;
// Reserve JSON and data-URL framing inside the adapter's encoded body cap.
const imageTotalBytes = MAX_PROVIDER_MEDIA_JSON_BODY_BYTES * 3 / 4 - 1024 * 1024;

export function seedanceVideoReferenceRoute(maxVideos: number, durations: readonly number[]): ProductionCapabilityV1["routes"][number] {
  const maxBytes = 200 * 1024 * 1024;
  return {
    id: "reference-video", subjects: ["human", ...subjects], inputs: [{
      role: "source_video", min: 1, max: maxVideos, media_types: ["video/mp4", "video/quicktime"],
      max_bytes: maxBytes, streaming: true,
    }],
    max_total_bytes: maxVideos * maxBytes, reference_derivation: false, lip_sync: "none",
    duration_parameter: "duration", duration_seconds: [...durations], request_parameters: { resolution: "720p" },
  };
}

/** Project native production routes from the same validated bindings used for provider calls. */
export function arkAgentPlanProductionModel(binding: DirectMediaModelBinding, manual = false): ProductionModel {
  const { protocol } = binding;
  const identity = {
    schema_version: 1, mapping_version: "production-routes-1",
    adapter: protocol.adapter, model_id: protocol.model_id, model_version: protocol.model_version,
  };
  if (protocol.protocol === "ark-agent-plan-image-v3-sync" && protocol.input_roles.includes("reference_image")) return {
    capability: productionCapabilitySchema.parse({
      ...identity, capability: "image", routes: [{
        id: "image", subjects: ["human", ...subjects],
        inputs: [{ role: "reference_image", min: 0, max: manual ? agentPlanManualImageInputLimit : agentPlanImageInputLimit, media_types: mediaTypes, max_bytes: maxMediaBytes, streaming: false }],
        max_total_bytes: imageTotalBytes, reference_derivation: true, lip_sync: "none", duration_seconds: [],
      }],
    }),
    image_configuration: imageGenerationConstraintsSchema.parse({
      schema_version: 1, id: manual ? `${protocol.provider_id}.manual-image` : `${protocol.provider_id}.${protocol.model_id.replace(/^doubao-/u, "")}`,
      version: protocol.model_version, dimensions: agentPlanImageDimensions,
    }),
  };
  if (protocol.protocol !== "ark-agent-plan-video-v3-async" || !protocol.input_roles.includes("first_frame")) {
    throw new TypeError("Agent Plan production media binding is invalid");
  }
  const resolutions = new Set<string>(agentPlanVideoModelDefinition(protocol.model_id, manual).resolutions);
  const durationSeconds = agentPlanVideoDurations(protocol.model_id, manual);
  const routes = agentPlanVideoProductionOutputs.filter(output => resolutions.has(output.resolution)).map(({ id, resolution, width, height }) => {
    const parameters = { ratio: "adaptive", resolution, generate_audio: false };
    binding.parameters.parse({ ...parameters, duration: durationSeconds[0] });
    return {
      id, subjects, output_sizes: [{ width, height }],
      inputs: [{ role: "first_frame", min: 1, max: 1, media_types: mediaTypes, max_bytes: maxMediaBytes, streaming: false }],
      max_total_bytes: maxMediaBytes, reference_derivation: false, lip_sync: "none",
      duration_parameter: "duration", duration_seconds: durationSeconds, request_parameters: parameters,
    };
  });
  const model = agentPlanVideoModelDefinition(protocol.model_id, manual);
  const referenceRoutes = protocol.input_roles.includes("reference_video") ? [seedanceVideoReferenceRoute(model.maxVideos, durationSeconds)] : [];
  return { capability: productionCapabilitySchema.parse({ ...identity, capability: "video", routes: [...routes, ...referenceRoutes] }) };
}
