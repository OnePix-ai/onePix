import { dashScopeVideoTerminalFailureClass } from "../dashscope/video-terminal-failure.js";
import { z } from "zod";

import { parseDashScopeProviderJson } from "../dashscope/schemas.js";
import { directMediaResultSourceSchema } from "../direct-media/materialization.js";

const taskIdSchema = z.string().min(1).max(512);
const envelopeMetadata = {
  model: z.unknown().optional(),
  code: z.union([z.null(), z.literal("")]).optional(),
  message: z.string().max(4_096).optional(),
  request_id: z.string().min(1).max(256).optional(),
  status_code: z.number().int().min(200).max(299).optional(),
};
const resultUrlSchema = z.string().min(1).max(8_192).refine((url) =>
  directMediaResultSourceSchema.safeParse({ kind: "url", url }).success
);

// Token Plan discovers new video models independently of reviewed DashScope
// models. Decode the lifecycle fields we consume; bounded provider metadata such
// as Wan 3 usage.fps must not change whether a task result is accepted.
const acceptedResponseSchema = z.object({
  ...envelopeMetadata,
  output: z.object({
    task_id: taskIdSchema,
    task_status: z.literal("PENDING"),
  }).strip(),
}).strip();
const pollResponseSchema = z.object({
  ...envelopeMetadata,
  output: z.discriminatedUnion("task_status", [
    z.object({
      task_id: taskIdSchema,
      task_status: z.enum(["PENDING", "RUNNING"]),
    }).strip(),
    z.object({
      task_id: taskIdSchema,
      task_status: z.literal("SUCCEEDED"),
      model: z.unknown().optional(),
      video_url: resultUrlSchema,
      last_frame_url: z.unknown().optional(),
    }).strip(),
    z.object({
      task_id: taskIdSchema,
      task_status: z.enum(["CANCELED", "FAILED", "UNKNOWN"]),
      code: z.unknown().optional(),
    }).strip(),
  ]),
}).strip();

export function parseTokenPlanVideoAcceptedResponse(body: Uint8Array) {
  return acceptedResponseSchema.parse(parseDashScopeProviderJson(body));
}

export function parseTokenPlanVideoPollResponse(body: Uint8Array) {
  const parsed = pollResponseSchema.parse(parseDashScopeProviderJson(body));
  const output = parsed.output;
  if (output.task_status === "FAILED" || output.task_status === "CANCELED" || output.task_status === "UNKNOWN") {
    const { code, ...safeOutput } = output;
    return { ...parsed, output: { ...safeOutput, failure_class: dashScopeVideoTerminalFailureClass(code) } };
  }
  return { ...parsed, output };
}
