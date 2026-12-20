import { z } from "zod";
import { imageGenerationSizeSchema } from "./image-configuration.js";

/** Limits on a direct video request, as proven by its retained adapter. */
export const directVideoConfigurationSchema = z.object({
  max_reference_videos: z.number().int().nonnegative().max(50).optional(),
  max_reference_images: z.number().int().nonnegative().max(50),
  max_reference_audio: z.number().int().nonnegative().max(50),
  frames_and_references: z.enum(["separate", "combined", "conditional"]),
  last_frame_requires_first: z.boolean(),
  audio_reference_requires_image: z.boolean(),
  native_audio: z.boolean(),
  default_generate_audio: z.boolean(),
  output_sizes: z.array(imageGenerationSizeSchema).min(1).max(64),
  min_duration_seconds: z.number().positive(),
  max_duration_seconds: z.number().positive(),
}).strict().refine(config => config.min_duration_seconds <= config.max_duration_seconds, "Video duration bounds are reversed")
  .refine(config => !config.default_generate_audio || config.native_audio, "Default audio requires native audio support");

export type DirectVideoConfiguration = z.infer<typeof directVideoConfigurationSchema>;
