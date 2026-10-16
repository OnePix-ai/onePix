import {styleExecutionCapabilitiesSchema,type GenerationCapabilitySelection,type StyleExecutionCapabilitiesV1} from "@onepix/model-ports";

/** Shared request-prompt projection only. Provider-specific reference/native maps must be added explicitly. */
export function promptStyleExecutionCapabilities(selection:GenerationCapabilitySelection,mediaKind:"image"|"video"):StyleExecutionCapabilitiesV1{
 return styleExecutionCapabilitiesSchema.parse({schema_version:1,mapping_version:"style-prompt-guidance-1",selection,media_kind:mediaKind,mechanisms:["prompt-guidance"],prompt_fields:["art","camera","brand.generation_palette"],style_reference_capacity:0,native_parameters:[]});
}
