import {
  seriesProductionInputSchema,shortDramaPipelineInputSchema,assetPreparationPipelineInputSchema,
  actionTransferDraftInputSchema,
  assetBasedDraftInputSchema,
  audioTranscriptionInputSchema,
  digitalHumanDraftInputSchema,
  imageToVideoDraftInputSchema,
  standardDraftInputSchema,
} from "@onepix/application";
import { desktopBatchCreateInputSchema } from "@onepix/contracts/batch";
import {
  portableJsonSchemaFromZod,
  type AgentPlanningExecutionKind,
  type AgentPlanningExecutionSchemaCatalog,
} from "@onepix/agent-runtime";

function deepFreeze<T>(value: T, visited = new WeakSet<object>()): T {
  if (value === null || typeof value !== "object" || visited.has(value)) {
    return value;
  }
  visited.add(value);
  for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(value))) {
    if ("value" in descriptor) deepFreeze(descriptor.value, visited);
  }
  return Object.freeze(value);
}

export const desktopAgentPlanningExecutionSchemas = deepFreeze({
  "series-production":portableJsonSchemaFromZod(seriesProductionInputSchema),"short-drama":portableJsonSchemaFromZod(shortDramaPipelineInputSchema),"asset-preparation":portableJsonSchemaFromZod(assetPreparationPipelineInputSchema),
  "action-transfer": portableJsonSchemaFromZod(actionTransferDraftInputSchema),
  "asset-based": portableJsonSchemaFromZod(assetBasedDraftInputSchema),
  "audio-transcription": portableJsonSchemaFromZod(audioTranscriptionInputSchema),
  batch: portableJsonSchemaFromZod(desktopBatchCreateInputSchema),
  "digital-human": portableJsonSchemaFromZod(digitalHumanDraftInputSchema),
  "image-to-video": portableJsonSchemaFromZod(imageToVideoDraftInputSchema),
  standard: portableJsonSchemaFromZod(standardDraftInputSchema),
}) satisfies AgentPlanningExecutionSchemaCatalog;

export function validateDesktopAgentPlanningExecutionRequest(
  kind: AgentPlanningExecutionKind,
  input: unknown,
): boolean {
  switch (kind) {
    case "series-production":return seriesProductionInputSchema.safeParse(input).success;
    case "short-drama":return shortDramaPipelineInputSchema.safeParse(input).success;
    case "asset-preparation":return assetPreparationPipelineInputSchema.safeParse(input).success;
    case "action-transfer":
      return actionTransferDraftInputSchema.safeParse(input).success;
    case "asset-based":
      return assetBasedDraftInputSchema.safeParse(input).success;
    case "audio-transcription":
      return audioTranscriptionInputSchema.safeParse(input).success;
    case "batch":
      return desktopBatchCreateInputSchema.safeParse(input).success;
    case "digital-human":
      return digitalHumanDraftInputSchema.safeParse(input).success;
    case "image-to-video":
      return imageToVideoDraftInputSchema.safeParse(input).success;
    case "standard":
      return standardDraftInputSchema.safeParse(input).success;
  }
}
