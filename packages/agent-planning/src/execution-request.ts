import {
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

const parsedAgentExecutionRequestSchema = z.discriminatedUnion("kind", [
  z.object({ input: standardInputSchema, kind: z.literal("standard") }).strict(),
  z.object({ input: assetBasedInputSchema, kind: z.literal("asset-based") }).strict(),
  z.object({ input: digitalHumanInputSchema, kind: z.literal("digital-human") }).strict(),
  z.object({ input: imageToVideoInputSchema, kind: z.literal("image-to-video") }).strict(),
  z.object({ input: actionTransferInputSchema, kind: z.literal("action-transfer") }).strict(),
  z.object({ input: audioTranscriptionInputSchema, kind: z.literal("audio-transcription") }).strict(),
  z.object({ input: desktopBatchCreateInputSchema, kind: z.literal("batch") }).strict(),
]);

/** Describes the structural contract without replacing the guarded runtime parser. */
const requestKinds = parsedAgentExecutionRequestSchema.options;
export const agentExecutionRequestInputJsonSchema = portableJsonSchemaFromZod(z.discriminatedUnion("kind", [
  requestKinds[0], requestKinds[1].extend({ input: assetBasedInputStructureSchema }), requestKinds[2],
  requestKinds[3], requestKinds[4], requestKinds[5], requestKinds[6],
]));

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
        context.addIssue({
          code: "custom",
          message: issue.message,
          path: [...issue.path],
        });
      }
      return z.NEVER;
    }
    return parsed.data;
  });

export function parseAgentExecutionRequest(value: unknown): AgentExecutionRequestV1 {
  return agentExecutionRequestSchema.parse(value);
}

export type AgentExecutionRequestV1 = z.output<typeof parsedAgentExecutionRequestSchema>;
