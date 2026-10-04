import { createHash } from "node:crypto";

import { z } from "zod";

import { canonicalProviderJson } from "../core/canonical-json.js";
import { createDirectMediaParameterValidator } from "../direct-media/parameters.js";

const taskRefSchema = z.string().min(1).max(256)
  .regex(/^[A-Za-z0-9._:-]+$/u);
const externalTaskIdSchema = z.string().length(52)
  .regex(/^[a-z2-7]+$/u);
const resultUrlSchema = z.string().min(1).max(8_192);

export const klingVideoParameterValidator = createDirectMediaParameterValidator({
  aspect_ratio: {
    default: "16:9",
    kind: "enum",
    values: ["16:9", "9:16", "1:1"],
  },
  duration: { default: 5, kind: "integer", maximum: 15, minimum: 1 },
  mode: { default: "pro", kind: "enum", values: ["std", "pro"] },
  negative_prompt: {
    default: "",
    kind: "string",
    maximum_length: 2_500,
    minimum_length: 0,
  },
  sound: { default: "on", kind: "enum", values: ["on", "off"] },
});

export const klingVideoAcceptedResponseSchema = z.object({
  code: z.number().int(),
  data: z.object({ task_id: taskRefSchema }).strict(),
  message: z.string().max(4_096).optional(),
  request_id: z.string().min(1).max(256).optional(),
}).strict();

const klingVideoResultSchema = z.object({
  duration: z.string().max(32).optional(),
  id: z.string().min(1).max(256).optional(),
  url: resultUrlSchema,
}).strict();

export const klingVideoPollResponseSchema = z.object({
  code: z.number().int(),
  data: z.object({
    task_id: taskRefSchema.optional(),
    task_result: z.object({
      videos: z.array(klingVideoResultSchema).min(1).max(16),
    }).strict().optional(),
    task_status: z.enum(["submitted", "processing", "succeed", "failed"]),
    task_status_msg: z.string().max(4_096).optional(),
  }).strict(),
  message: z.string().max(4_096).optional(),
  request_id: z.string().min(1).max(256).optional(),
}).strict();

export const klingVideoReconcileResponseSchema = z.object({
  code: z.number().int(),
  data: z.object({ task_id: taskRefSchema }).strict(),
  message: z.string().max(4_096).optional(),
  request_id: z.string().min(1).max(256).optional(),
}).strict();

const externalTaskInputSchema = z.object({
  correlation_id: z.string().regex(/^correlation_[a-z0-9]{26}$/u),
  operation: z.enum(["kling-text-video", "kling-image-video"]),
  protocol_digest: z.string().regex(/^[a-f0-9]{64}$/u),
  task_id: z.string().regex(/^task_[a-z0-9]{26}$/u),
}).strict();

export function createKlingExternalTaskId(input: {
  readonly correlation_id: string;
  readonly operation: "kling-image-video" | "kling-text-video";
  readonly protocol_digest: string;
  readonly task_id: string;
}): string {
  const parsed = externalTaskInputSchema.parse(input);
  const digest = createHash("sha256")
    .update(canonicalProviderJson(parsed), "utf8")
    .digest();
  return externalTaskIdSchema.parse(base32Lower(digest));
}

export function parseKlingProviderJson(body: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
  } catch {
    throw new TypeError("Invalid Kling JSON response");
  }
}

function base32Lower(bytes: Uint8Array): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
  let bits = 0;
  let buffer = 0;
  let output = "";
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      output += alphabet[(buffer >>> bits) & 31];
      buffer &= (1 << bits) - 1;
    }
  }
  if (bits > 0) output += alphabet[(buffer << (5 - bits)) & 31];
  return output;
}
