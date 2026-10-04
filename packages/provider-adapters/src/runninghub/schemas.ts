import { z } from "zod";

import {
  workflowDescriptorSchema,
  type WorkflowDescriptor,
} from "@onepix/model-ports";

import {
  assertWorkflowJsonBounds,
  assertWorkflowSourceBytes,
  parseJsonWithoutDuplicateKeys,
} from "../workflow/compiler.js";

export const MAX_RUNNINGHUB_RESPONSE_BYTES = 4 * 1024 * 1024;
export const MAX_RUNNINGHUB_UPLOAD_BYTES = 1024 * 1024 - 4 * 1024;
export const RUNNINGHUB_POLL_INTERVAL_MS = 25;

const digestSchema = z.string().regex(/^[a-f0-9]{64}$/u);
const identifierSchema = z.string().regex(/^[A-Za-z_][A-Za-z0-9_-]{0,127}$/u);
const nodeIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/u);
export const runningHubTaskIdSchema = z.string().regex(/^[1-9][0-9]{0,19}$/u);

export const runningHubInputBindingSchema = z.object({
  input_field: identifierSchema,
  media_kind: z.enum(["audio", "image", "video"]).optional(),
  node_id: nodeIdSchema,
  parameter: identifierSchema,
  required: z.boolean(),
  source: z.enum(["parameter", "resource"]),
}).strict().superRefine((value, context) => {
  if ((value.source === "resource") !== (value.media_kind !== undefined)) {
    context.addIssue({
      code: "custom",
      message: "RunningHub resource bindings require one media kind",
      path: ["media_kind"],
    });
  }
});

export type RunningHubInputBinding = z.infer<typeof runningHubInputBindingSchema>;

export const runningHubOutputBindingSchema = z.object({
  media_kind: z.enum(["audio", "image", "video"]),
  node_id: nodeIdSchema,
  output: identifierSchema,
}).strict();

export type RunningHubOutputBinding = z.infer<typeof runningHubOutputBindingSchema>;

export interface RunningHubWorkflowBundle {
  readonly descriptor: WorkflowDescriptor;
  readonly inputs: readonly RunningHubInputBinding[];
  readonly kind: "runninghub";
  readonly outputs: readonly RunningHubOutputBinding[];
  readonly provider_digest: string;
  readonly remote_workflow_ref: string;
  readonly source_sha256: string;
  readonly source_workflow_digest: string;
}

export const runningHubWorkflowBundleSchema = z.object({
  descriptor: workflowDescriptorSchema,
  inputs: z.array(runningHubInputBindingSchema).max(256),
  kind: z.literal("runninghub"),
  outputs: z.array(runningHubOutputBindingSchema).min(1).max(64),
  provider_digest: digestSchema,
  remote_workflow_ref: runningHubTaskIdSchema,
  source_sha256: digestSchema,
  source_workflow_digest: digestSchema,
}).strict();

const messageSchema = z.string().max(512);

export const runningHubMetadataResponseSchema = z.object({
  code: z.literal(0),
  data: z.object({
    prompt: z.string().min(2).max(MAX_RUNNINGHUB_RESPONSE_BYTES),
  }).strict(),
  msg: messageSchema,
}).strict();

export const runningHubUploadResponseSchema = z.object({
  code: z.literal(0),
  data: z.object({
    fileName: z.string().min(1).max(1_024),
    fileType: z.literal("input"),
  }).strict(),
  msg: messageSchema,
}).strict();

const nullableMoneySchema = z.union([z.string().max(128), z.number().finite(), z.null()]);

export const runningHubCreateResponseSchema = z.object({
  code: z.literal(0),
  data: z.object({
    clientId: z.string().max(256).nullable().optional(),
    errorCode: z.string().max(256).nullable().optional(),
    errorMessage: z.string().max(512).nullable().optional(),
    failedReason: z.string().max(512).nullable().optional(),
    netWssUrl: z.string().max(2_048).nullable().optional(),
    promptTips: z.string().max(65_536).nullable().optional(),
    results: z.array(z.object({
      outputType: z.string().min(1).max(64),
      url: z.string().min(1).max(4_096),
    }).strict()).max(64).optional(),
    status: z.string().max(64).optional(),
    taskId: runningHubTaskIdSchema,
    taskStatus: z.string().max(64).optional(),
    usage: z.object({
      consumeCoins: nullableMoneySchema.optional(),
      consumeMoney: nullableMoneySchema.optional(),
      taskCostTime: nullableMoneySchema.optional(),
      thirdPartyConsumeMoney: nullableMoneySchema.optional(),
    }).strict().optional(),
  }).strict(),
  msg: messageSchema,
}).strict();

export const runningHubOutputFileSchema = z.object({
  consumeCoins: nullableMoneySchema.optional(),
  consumeMoney: nullableMoneySchema.optional(),
  fileType: z.string().min(1).max(32),
  fileUrl: z.string().min(1).max(4_096),
  nodeId: z.string().max(128).optional(),
  taskCostTime: nullableMoneySchema.optional(),
  thirdPartyConsumeMoney: nullableMoneySchema.optional(),
}).strict();

const runningHubPendingOutputSchema = z.object({
  code: z.union([z.literal(804), z.literal(813)]),
  data: z.unknown(),
  msg: messageSchema,
}).strict();

const runningHubSuccessfulOutputSchema = z.object({
  code: z.literal(0),
  data: z.array(runningHubOutputFileSchema).min(1).max(64),
  msg: messageSchema,
}).strict();

export const runningHubOutputResponseSchema = z.union([
  runningHubPendingOutputSchema,
  runningHubSuccessfulOutputSchema,
]);

const documentedTerminalCodes = [
  301, 380, 412, 415, 416, 421, 423, 433, 435, 436, 500,
  801, 802, 803, 805, 806, 807, 808, 809, 810, 811, 812,
  901, 1000, 1001, 1002, 1003, 1004, 1005, 1006, 1007,
  1008, 1009, 1010, 1011, 1012, 1013, 1014, 1015, 1101,
  1501, 1504, 1505,
] as const;

export const runningHubTerminalResponseSchema = z.object({
  code: z.union(documentedTerminalCodes.map((code) => z.literal(code))),
  data: z.unknown(),
  msg: messageSchema,
}).strict();

export type RunningHubTerminalResponse = z.infer<typeof runningHubTerminalResponseSchema>;

export function parseBoundedRunningHubJson(body: Uint8Array): unknown {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(body);
  assertWorkflowSourceBytes(text, MAX_RUNNINGHUB_RESPONSE_BYTES);
  const parsed = parseJsonWithoutDuplicateKeys(text, "RunningHub response");
  assertWorkflowJsonBounds(parsed);
  return parsed;
}

export function runningHubOutputMedia(fileType: string): {
  readonly content_type: string;
  readonly kind: "audio" | "image" | "video";
} | undefined {
  switch (fileType.toLowerCase()) {
    case "jpeg":
    case "jpg": return { content_type: "image/jpeg", kind: "image" };
    case "png": return { content_type: "image/png", kind: "image" };
    case "webp": return { content_type: "image/webp", kind: "image" };
    case "avi": return { content_type: "video/x-msvideo", kind: "video" };
    case "mkv": return { content_type: "video/x-matroska", kind: "video" };
    case "mov": return { content_type: "video/quicktime", kind: "video" };
    case "mp4": return { content_type: "video/mp4", kind: "video" };
    case "webm": return { content_type: "video/webm", kind: "video" };
    case "flac": return { content_type: "audio/flac", kind: "audio" };
    case "m4a": return { content_type: "audio/mp4", kind: "audio" };
    case "mp3": return { content_type: "audio/mpeg", kind: "audio" };
    case "wav": return { content_type: "audio/wav", kind: "audio" };
    default: return undefined;
  }
}
