import {
  seriesProductionInputSchema,shortDramaPipelineInputSchema,assetPreparationPipelineInputSchema,
  actionTransferInputSchema,
  audioTranscriptionInputSchema,
  assetBasedInputSchema,
  assetBasedInputStructureSchema,
  digitalHumanInputSchema,
  imageToVideoInputSchema,
  standardInputSchema,
} from "@onepix/application";
import {
  preflightSafeJsonValue,
  portableJsonSchemaFromZod,
  type JsonPreflightOptions,
} from "@onepix/agent-contracts";
import { desktopBatchCreateInputSchema } from "@onepix/contracts/batch";
import { z } from "zod";

export const MAX_AGENT_TYPED_EXECUTION_REQUEST_BYTES = 256 * 1_024;

const executionRequestSafetyOptions: JsonPreflightOptions = {
  maxArrayItems: 4_096,
  maxDepth: 64,
  maxNodes: 32_768,
  maxObjectKeys: 1_024,
  maxSerializedBytes: MAX_AGENT_TYPED_EXECUTION_REQUEST_BYTES,
  maxStringBytes: MAX_AGENT_TYPED_EXECUTION_REQUEST_BYTES,
};

const requestKinds={
 standard:z.object({input:standardInputSchema,kind:z.literal("standard")}).strict(),
 "asset-based":z.object({input:assetBasedInputSchema,kind:z.literal("asset-based")}).strict(),
 "digital-human":z.object({input:digitalHumanInputSchema,kind:z.literal("digital-human")}).strict(),
 "image-to-video":z.object({input:imageToVideoInputSchema,kind:z.literal("image-to-video")}).strict(),
 "action-transfer":z.object({input:actionTransferInputSchema,kind:z.literal("action-transfer")}).strict(),
 "audio-transcription":z.object({input:audioTranscriptionInputSchema,kind:z.literal("audio-transcription")}).strict(),
 batch:z.object({input:desktopBatchCreateInputSchema,kind:z.literal("batch")}).strict(),
 "asset-preparation":z.object({input:assetPreparationPipelineInputSchema,kind:z.literal("asset-preparation")}).strict(),
 "series-production":z.object({input:seriesProductionInputSchema,kind:z.literal("series-production")}).strict(),
 "short-drama":z.object({input:shortDramaPipelineInputSchema,kind:z.literal("short-drama")}).strict(),
};
const parsedAgentExecutionRequestSchema=z.discriminatedUnion("kind",[requestKinds.standard,requestKinds["asset-based"],requestKinds["digital-human"],requestKinds["image-to-video"],requestKinds["action-transfer"],requestKinds["audio-transcription"],requestKinds.batch,requestKinds["asset-preparation"],requestKinds["short-drama"],requestKinds["series-production"]]);
/** Named branches preserve the structural asset schema without relying on array positions. */
export const agentExecutionRequestInputJsonSchema=portableJsonSchemaFromZod(z.discriminatedUnion("kind",[requestKinds.standard,requestKinds["asset-based"].extend({input:assetBasedInputStructureSchema}),requestKinds["digital-human"],requestKinds["image-to-video"],requestKinds["action-transfer"],requestKinds["audio-transcription"],requestKinds.batch,requestKinds["asset-preparation"],requestKinds["short-drama"],requestKinds["series-production"]]),{reuseDefinitions:true});

export const agentExecutionRequestSchema = z
  .unknown()
  .transform((value, context) => {
    const snapshot = preflightSafeJsonValue(value, executionRequestSafetyOptions);
    if (!snapshot.ok) {
      for (const issue of snapshot.issues) {
        context.addIssue({
          code: "custom",
          message: issue.message,
          path: [...issue.path],
        });
      }
      return z.NEVER;
    }
    const parsed = parsedAgentExecutionRequestSchema.safeParse(snapshot.value);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        const detail = { message: issue.message, path: [...issue.path] };
        // Preserve the expected JSON type for repair without copying rejected values or arbitrary metadata.
        context.addIssue(issue.code === "invalid_type"
          ? { ...detail, code: issue.code, expected: issue.expected }
          : { ...detail, code: "custom" });
      }
      return z.NEVER;
    }
    return parsed.data;
  });

export function parseAgentExecutionRequest(value: unknown): AgentExecutionRequestV1 {
  return agentExecutionRequestSchema.parse(value);
}

export type AgentExecutionRequestV1 = z.output<typeof parsedAgentExecutionRequestSchema>;
