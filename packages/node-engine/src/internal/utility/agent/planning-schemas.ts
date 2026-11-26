import {
  seriesProductionAuthoringInputSchema,seriesRetainedRetryInputSchema,shortDramaPipelineInputSchema,assetPreparationPipelineInputSchema,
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

function executionSchemaCatalog(options:{readonly reuseDefinitions?:boolean}={}) {return {
  "series-production":portableJsonSchemaFromZod(seriesProductionAuthoringInputSchema,options),"short-drama":portableJsonSchemaFromZod(shortDramaPipelineInputSchema,options),"asset-preparation":portableJsonSchemaFromZod(assetPreparationPipelineInputSchema,options),
  "action-transfer": portableJsonSchemaFromZod(actionTransferDraftInputSchema,options),
  "asset-based": portableJsonSchemaFromZod(assetBasedDraftInputSchema,options),
  "audio-transcription": portableJsonSchemaFromZod(audioTranscriptionInputSchema,options),
  batch: portableJsonSchemaFromZod(desktopBatchCreateInputSchema,options),
  "digital-human": portableJsonSchemaFromZod(digitalHumanDraftInputSchema,options),
  "image-to-video": portableJsonSchemaFromZod(imageToVideoDraftInputSchema,options),
  standard: portableJsonSchemaFromZod(standardDraftInputSchema,options),
} satisfies AgentPlanningExecutionSchemaCatalog;}

export const desktopAgentPlanningExecutionSchemas=deepFreeze(executionSchemaCatalog());
/** Same authoritative Zod contracts; definition reuse is model-facing guidance only. */
export const desktopAgentPlanningCompactExecutionSchemas=deepFreeze(executionSchemaCatalog({reuseDefinitions:true}));
export const desktopSeriesRetainedRetryExecutionSchema=deepFreeze(portableJsonSchemaFromZod(seriesRetainedRetryInputSchema));

export function validateDesktopAgentPlanningExecutionRequest(
  kind: AgentPlanningExecutionKind,
  input: unknown,
  reportIssues?: (issues: readonly AgentPlanningValidationIssue[]) => void,
  context?: {readonly series_retained_retry: true},
): boolean {
  const schemas = {
    "series-production": seriesProductionAuthoringInputSchema,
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
  const schema = kind === "series-production" && context?.series_retained_retry ? seriesRetainedRetryInputSchema : schemas[kind];
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    reportIssues?.(parsed.error.issues.map(issue => ({
      code: issue.code, path: issue.path,
      ...(issue.code === "invalid_type" ? { expected: issue.expected } : {}),
    })));
  }
  return parsed.success;
}
