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
  type AgentPlanningValidationIssue,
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
  reportIssues?: (issues: readonly AgentPlanningValidationIssue[]) => void,
): boolean {
  const schemas = {
    "series-production": seriesProductionInputSchema,
    "short-drama": shortDramaPipelineInputSchema,
    "asset-preparation": assetPreparationPipelineInputSchema,
    "action-transfer": actionTransferDraftInputSchema,
    "asset-based": assetBasedDraftInputSchema,
    "audio-transcription": audioTranscriptionInputSchema,
    batch: desktopBatchCreateInputSchema,
    "digital-human": digitalHumanDraftInputSchema,
    "image-to-video": imageToVideoDraftInputSchema,
    standard: standardDraftInputSchema,
  };
  const parsed = schemas[kind].safeParse(input);
  if (!parsed.success) {
    reportIssues?.(parsed.error.issues.map(({ code, path }) => ({ code, path })));
  }
  return parsed.success;
}
