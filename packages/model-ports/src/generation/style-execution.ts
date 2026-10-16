import {z} from "zod";
import {generationCapabilitySelectionSchema} from "./common.js";

/** Versioned semantic mapping. General image inputs do not imply independent style conditioning. */
export const styleExecutionCapabilitiesSchema=z.object({
  schema_version:z.literal(1),mapping_version:z.literal("style-prompt-guidance-1"),
  selection:generationCapabilitySelectionSchema,media_kind:z.enum(["image","video"]),
  mechanisms:z.tuple([z.literal("prompt-guidance")]),
  prompt_fields:z.tuple([z.literal("art"),z.literal("camera"),z.literal("brand.generation_palette")]),
  style_reference_capacity:z.literal(0),native_parameters:z.array(z.never()).max(0),
}).strict();
export type StyleExecutionCapabilitiesV1=z.infer<typeof styleExecutionCapabilitiesSchema>;
