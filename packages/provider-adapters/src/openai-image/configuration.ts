import {imageGenerationConstraintsSchema} from "@onepix/model-ports";
/** Describes the dimensions enforced by this adapter, not remote availability. */
export const openAiImageConfiguration=imageGenerationConstraintsSchema.parse({schema_version:1,id:"openai-image.gpt-image-2",version:"1",dimensions:{kind:"range",multiple:16,min_edge:16,max_edge:3840,min_pixels:655360,max_pixels:8294400,max_aspect_ratio:3}});
