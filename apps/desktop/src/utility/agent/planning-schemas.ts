import {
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
  "action-transfer": portableJsonSchemaFromZod(actionTransferDraftInputSchema),
  "asset-based": portableJsonSchemaFromZod(assetBasedDraftInputSchema),
  "audio-transcription": portableJsonSchemaFromZod(audioTranscriptionInputSchema),
  batch: portableJsonSchemaFromZod(desktopBatchCreateInputSchema),
  "digital-human": portableJsonSchemaFromZod(digitalHumanDraftInputSchema),
  "image-to-video": portableJsonSchemaFromZod(imageToVideoDraftInputSchema),
  standard: portableJsonSchemaFromZod(standardDraftInputSchema),
}) satisfies AgentPlanningExecutionSchemaCatalog;
