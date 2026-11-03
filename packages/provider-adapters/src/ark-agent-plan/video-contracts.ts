import { z } from "zod";
import { createDirectMediaParameterValidator } from "../direct-media/parameters.js";

export function agentPlanVideoModelDefinition(modelId: string) {
  const modern = modelId === "doubao-seedance-2.5";
  if (!modern && !["doubao-seedance-2.0", "doubao-seedance-2.0-fast", "doubao-seedance-2.0-mini"].includes(modelId)) throw new TypeError("Unknown Agent Plan video model");
  return { modern, maxImages: modern ? 30 : 9, maxAudio: modern ? 10 : 3, maxDuration: modern ? 30 : 15,
    resolutions: modern ? ["480p", "720p", "1080p"] : modelId === "doubao-seedance-2.0" ? ["480p", "720p", "1080p", "4k"] : ["480p", "720p"] };
}

const validators = new Map<string, ReturnType<typeof createDirectMediaParameterValidator>>();
export function agentPlanVideoParameterValidator(modelId: string) {
  const existing = validators.get(modelId);
  if (existing !== undefined) return existing;
  const model = agentPlanVideoModelDefinition(modelId);
  const validator = createDirectMediaParameterValidator({
    duration: { kind: "enum", values: [-1, ...Array.from({length:model.maxDuration - 3}, (_, i) => i + 4)], default: 5 },
    generate_audio: { kind: "boolean", default: true },
    ratio: { kind: "enum", values: ["adaptive", "21:9", "16:9", "4:3", "1:1", "3:4", "9:16"], default: "adaptive" },
    resolution: { kind: "enum", values: model.resolutions, default: "720p" },
    return_last_frame: { kind: "boolean", default: false },
    watermark: { kind: "boolean", default: false },
    web_search: { kind: "boolean", default: false },
  });
  validators.set(modelId, validator);
  return validator;
}

// Preserve officially extensible response fields while pinning the task and model in the adapter.
export const agentPlanVideoPollResponseSchema = z.object({
  id: z.string().min(1).max(256),
  model: z.string().min(1).max(256),
  status: z.string().min(1).max(256),
  content: z.object({ video_url: z.string().url() }).passthrough().optional(),
}).passthrough();
