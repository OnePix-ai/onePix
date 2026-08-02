import { strictJsonValueSchema, textTokenUsageSchema } from "@onepix/model-ports";
import { parse as parseWithoutDuplicateKeys } from "json-dup-key-validator";
import { z } from "zod";

const MAX_PROVIDER_JSON_BYTES = 1024 * 1024;
const MAX_PROVIDER_JSON_DEPTH = 64;

const tokenCountSchema = z.number().int().safe().nonnegative();
const inputTokenDetailsSchema = z.object({
  cached_tokens: tokenCountSchema.optional(),
  image_tokens: tokenCountSchema.optional(),
  text_tokens: tokenCountSchema.optional(),
  video_tokens: tokenCountSchema.optional(),
}).strict();
const outputTokenDetailsSchema = z.object({
  reasoning_tokens: tokenCountSchema.optional(),
  text_tokens: tokenCountSchema.optional(),
}).strict();

const usageSchema = z.object({
  cached_tokens: tokenCountSchema.optional(),
  image_tokens: tokenCountSchema.optional(),
  input_tokens: z.number().int().safe().nonnegative(),
  input_tokens_details: inputTokenDetailsSchema.optional(),
  output_tokens: z.number().int().safe().nonnegative(),
  output_tokens_details: outputTokenDetailsSchema.optional(),
  total_tokens: tokenCountSchema.optional(),
  video_tokens: tokenCountSchema.optional(),
}).strict().superRefine((usage, context) => {
  const totalTokens = usage.input_tokens + usage.output_tokens;
  if (!Number.isSafeInteger(totalTokens) ||
    (usage.total_tokens !== undefined && usage.total_tokens !== totalTokens)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Usage total is invalid" });
  }
}).transform((usage) => textTokenUsageSchema.parse({
  input_tokens: usage.input_tokens,
  output_tokens: usage.output_tokens,
  total_tokens: usage.input_tokens + usage.output_tokens,
}));

export const dashScopeVisionResponseSchema = z.object({
  output: z.object({
    choices: z.array(z.object({
      finish_reason: z.enum(["stop", "length"]).optional(),
      message: z.object({
        content: z.array(z.object({ text: z.string() }).strict()).length(1),
        reasoning_content: z.string().max(200_000).optional(),
        role: z.literal("assistant"),
      }).strict(),
    }).strict()).length(1),
  }).strict(),
  request_id: z.string().min(1).max(256).optional(),
  usage: usageSchema.optional(),
}).strict();

const imageContentSchema = z.object({
  image: z.string().min(1).max(8_192),
  type: z.literal("image"),
}).strict();

const imageChoiceSchema = z.object({
  finish_reason: z.literal("stop"),
  message: z.object({
    content: z.array(imageContentSchema).length(1),
    role: z.literal("assistant"),
  }).strict(),
}).strict();

const imageUsageSchema = z.object({
  characters: tokenCountSchema.optional(),
  height: z.number().int().positive().max(16_384).optional(),
  image_count: z.literal(1),
  input_tokens: tokenCountSchema.optional(),
  output_tokens: tokenCountSchema.optional(),
  size: z.string().regex(/^[1-9][0-9]{0,4}\*[1-9][0-9]{0,4}$/u).optional(),
  total_tokens: tokenCountSchema.optional(),
  width: z.number().int().positive().max(16_384).optional(),
}).strict().superRefine((usage, context) => {
  if ((usage.width === undefined) !== (usage.height === undefined)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Image usage dimensions are incomplete" });
  }
  const tokens = [usage.input_tokens, usage.output_tokens, usage.total_tokens];
  if (tokens.some((value) => value !== undefined) && tokens.some((value) => value === undefined)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Image usage tokens are incomplete" });
  } else if (
    usage.input_tokens !== undefined &&
    usage.output_tokens !== undefined &&
    usage.total_tokens !== usage.input_tokens + usage.output_tokens
  ) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Image usage total is invalid" });
  }
});

export const dashScopeImageSyncResponseSchema = z.object({
  output: z.object({
    choices: z.array(imageChoiceSchema).length(1),
    finished: z.literal(true),
  }).strict(),
  request_id: z.string().min(1).max(256).optional(),
  usage: imageUsageSchema.optional(),
}).strict();

export const dashScopeImageAsyncAcceptedResponseSchema = z.object({
  output: z.object({
    task_id: z.string().min(1).max(512),
    task_status: z.literal("PENDING"),
  }).strict(),
  request_id: z.string().min(1).max(256).optional(),
}).strict();

const pendingImageTaskSchema = z.object({
  output: z.object({
    finished: z.literal(false).optional(),
    scheduled_time: z.string().min(1).max(64).optional(),
    submit_time: z.string().min(1).max(64).optional(),
    task_id: z.string().min(1).max(512),
    task_status: z.enum(["PENDING", "RUNNING"]),
  }).strict(),
  request_id: z.string().min(1).max(256).optional(),
}).strict();

const successfulImageTaskSchema = z.object({
  output: z.object({
    choices: z.array(imageChoiceSchema).length(1),
    end_time: z.string().min(1).max(64).optional(),
    finished: z.literal(true),
    scheduled_time: z.string().min(1).max(64).optional(),
    submit_time: z.string().min(1).max(64).optional(),
    task_id: z.string().min(1).max(512),
    task_status: z.literal("SUCCEEDED"),
  }).strict(),
  request_id: z.string().min(1).max(256).optional(),
  usage: imageUsageSchema.optional(),
}).strict();

const failedImageTaskSchema = z.object({
  output: z.object({
    code: z.string().min(1).max(256),
    message: z.string().min(1).max(4_096),
    task_id: z.string().min(1).max(512),
    task_status: z.literal("FAILED"),
  }).strict(),
  request_id: z.string().min(1).max(256),
}).strict();

const unsuccessfulImageTaskSchema = z.object({
  output: z.object({
    end_time: z.string().min(1).max(64).optional(),
    finished: z.boolean().optional(),
    scheduled_time: z.string().min(1).max(64).optional(),
    submit_time: z.string().min(1).max(64).optional(),
    task_id: z.string().min(1).max(512),
    task_status: z.enum(["CANCELED", "UNKNOWN"]),
  }).strict(),
  request_id: z.string().min(1).max(256).optional(),
}).strict();

export const dashScopeImageAsyncPollResponseSchema = z.union([
  pendingImageTaskSchema,
  successfulImageTaskSchema,
  failedImageTaskSchema,
  unsuccessfulImageTaskSchema,
]);

export const dashScopeImageCancelResponseSchema = z.object({
  request_id: z.string().min(1).max(256),
}).strict();

export const dashScopeVideoAsyncAcceptedResponseSchema = z.object({
  output: z.object({
    task_id: z.string().min(1).max(512),
    task_status: z.literal("PENDING"),
  }).strict(),
  request_id: z.string().min(1).max(256).optional(),
}).strict();

const pendingVideoTaskSchema = z.object({
  output: z.object({
    scheduled_time: z.string().min(1).max(64).optional(),
    submit_time: z.string().min(1).max(64).optional(),
    task_id: z.string().min(1).max(512),
    task_status: z.enum(["PENDING", "RUNNING"]),
  }).strict(),
  request_id: z.string().min(1).max(256).optional(),
}).strict();

const successfulVideoTaskSchema = z.object({
  output: z.object({
    end_time: z.string().min(1).max(64).optional(),
    scheduled_time: z.string().min(1).max(64).optional(),
    submit_time: z.string().min(1).max(64).optional(),
    task_id: z.string().min(1).max(512),
    task_status: z.literal("SUCCEEDED"),
    video_url: z.string().min(1).max(8_192),
  }).strict(),
  request_id: z.string().min(1).max(256).optional(),
}).strict();

const failedVideoTaskSchema = z.object({
  output: z.object({
    code: z.string().min(1).max(256),
    message: z.string().min(1).max(4_096),
    task_id: z.string().min(1).max(512),
    task_status: z.literal("FAILED"),
  }).strict(),
  request_id: z.string().min(1).max(256),
}).strict();

const unsuccessfulVideoTaskSchema = z.object({
  output: z.object({
    end_time: z.string().min(1).max(64).optional(),
    task_id: z.string().min(1).max(512),
    task_status: z.enum(["CANCELED", "UNKNOWN"]),
  }).strict(),
  request_id: z.string().min(1).max(256).optional(),
}).strict();

export const dashScopeVideoAsyncPollResponseSchema = z.union([
  pendingVideoTaskSchema,
  successfulVideoTaskSchema,
  failedVideoTaskSchema,
  unsuccessfulVideoTaskSchema,
]);

export const dashScopeVideoCancelResponseSchema = z.object({
  request_id: z.string().min(1).max(256),
}).strict();

export function parseDashScopeProviderJson(body: Uint8Array): unknown {
  try {
    if (!(body instanceof Uint8Array) || body.byteLength > MAX_PROVIDER_JSON_BYTES) throw new TypeError();
    const text = new TextDecoder("utf-8", { fatal: true }).decode(body);
    assertBoundedJsonDepth(text);
    parseWithoutDuplicateKeys(text, false);
    return JSON.parse(text) as unknown;
  } catch {
    throw new TypeError("Provider JSON was invalid");
  }
}

export function parseDashScopeJsonText(text: string): Exclude<z.infer<typeof strictJsonValueSchema>, string> {
  const parsed = parseDashScopeProviderJson(new TextEncoder().encode(text));
  const value = strictJsonValueSchema.parse(parsed);
  if (typeof value === "string") throw new TypeError("Provider JSON result was invalid");
  return value;
}

function assertBoundedJsonDepth(text: string): void {
  let depth = 0;
  let escaped = false;
  let inString = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === "\"") inString = false;
      continue;
    }
    if (character === "\"") {
      inString = true;
      continue;
    }
    if (character === "{" || character === "[") {
      depth += 1;
      if (depth > MAX_PROVIDER_JSON_DEPTH) throw new TypeError();
    } else if (character === "}" || character === "]") {
      depth -= 1;
      if (depth < 0) throw new TypeError();
    }
  }
}
