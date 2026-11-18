import { strictJsonValueSchema, textTokenUsageSchema } from "@onepix/model-ports";
import { parse as parseWithoutDuplicateKeys } from "json-dup-key-validator";
import { z } from "zod";

import {
  createDirectMediaParameterValidator,
  type DirectMediaParameterValidator,
} from "../direct-media/parameters.js";
import { parseAssistantJsonText } from "../core/provider-json.js";

const MAX_PROVIDER_JSON_BYTES = 1024 * 1024;
const MAX_PROVIDER_JSON_DEPTH = 64;

const tokenCountSchema = z.number().int().safe().nonnegative();

const dashScopeVisionParameters = createDirectMediaParameterValidator({
  enable_thinking: { default: false, kind: "boolean" },
});
const dashScopeLegacyImageParameters = createDirectMediaParameterValidator({
  watermark: { default: false, kind: "boolean" },
});
const dashScopeWan27ImageParameters = createDirectMediaParameterValidator({
  thinking_mode: { default: true, kind: "boolean" },
  watermark: { default: false, kind: "boolean" },
});

export function dashScopeImageParameterValidator(
  modelId: string,
): DirectMediaParameterValidator | undefined {
  switch (modelId) {
    case "wan2.6-t2i": return dashScopeLegacyImageParameters;
    case "wan2.7-image":
    case "wan2.7-image-pro": return dashScopeWan27ImageParameters;
    default: return undefined;
  }
}

export function dashScopeVisionParameterValidator(
  modelId: string,
): DirectMediaParameterValidator | undefined {
  return dashScopeVisionModelVersion(modelId) !== undefined
    ? dashScopeVisionParameters
    : undefined;
}

export function dashScopeVisionModelVersion(modelId: string): string | undefined {
  switch (modelId) {
    case "qwen3.5-plus-2026-02-15": return "2026-02-15";
    case "qwen3.8-max": return "provider-managed";
    default: return undefined;
  }
}

const VIDEO_RATIOS = ["16:9", "9:16", "1:1", "4:3", "3:4"] as const;
const legacyVideoParameters = createDirectMediaParameterValidator({
  duration: { default: 5, kind: "integer", maximum: 10, minimum: 5 },
  negative_prompt: { kind: "string", maximum_length: 500, minimum_length: 0 },
  prompt_extend: { kind: "boolean" },
  ratio: { kind: "enum", values: ["1:1", "9:16", "16:9"] },
  resolution: { kind: "enum", values: ["720p", "1080p"] },
  seed: { kind: "integer", maximum: 2_147_483_647, minimum: 0 },
  shot_type: { default: "multi", kind: "enum", values: ["single", "multi"] },
  watermark: { default: false, kind: "boolean" },
});
const wan27I2vParameters = createDirectMediaParameterValidator({
  duration: { default: 5, kind: "integer", maximum: 15, minimum: 2 },
  negative_prompt: { kind: "string", maximum_length: 500, minimum_length: 0 },
  prompt_extend: { default: true, kind: "boolean" },
  resolution: { default: "1080P", kind: "enum", values: ["720P", "1080P"] },
  seed: { kind: "integer", maximum: 2_147_483_647, minimum: 0 },
  watermark: { default: false, kind: "boolean" },
});
const wan27T2vAndR2vParameters = createDirectMediaParameterValidator({
  duration: { default: 5, kind: "integer", maximum: 15, minimum: 2 },
  negative_prompt: { kind: "string", maximum_length: 500, minimum_length: 0 },
  prompt_extend: { default: true, kind: "boolean" },
  ratio: { default: "16:9", kind: "enum", values: VIDEO_RATIOS },
  resolution: { default: "1080P", kind: "enum", values: ["720P", "1080P"] },
  seed: { kind: "integer", maximum: 2_147_483_647, minimum: 0 },
  watermark: { default: false, kind: "boolean" },
});
const wan27VideoEditParameters = createDirectMediaParameterValidator({
  audio_setting: { default: "auto", kind: "enum", values: ["auto", "origin"] },
  duration: { default: 0, kind: "enum", values: [0, 2, 3, 4, 5, 6, 7, 8, 9, 10] },
  negative_prompt: { kind: "string", maximum_length: 500, minimum_length: 0 },
  prompt_extend: { default: true, kind: "boolean" },
  ratio: { kind: "enum", values: VIDEO_RATIOS },
  resolution: { default: "1080P", kind: "enum", values: ["720P", "1080P"] },
  seed: { kind: "integer", maximum: 2_147_483_647, minimum: 0 },
  watermark: { default: false, kind: "boolean" },
});

export function dashScopeVideoParameterValidator(
  modelId: string,
): DirectMediaParameterValidator | undefined {
  switch (modelId) {
    case "wan2.6-i2v": return legacyVideoParameters;
    case "wan2.7-i2v":
    case "wan2.7-i2v-2026-04-25": return wan27I2vParameters;
    case "wan2.7-r2v":
    case "wan2.7-r2v-2026-06-12":
    case "wan2.7-t2v":
    case "wan2.7-t2v-2026-06-12": return wan27T2vAndR2vParameters;
    case "wan2.7-videoedit": return wan27VideoEditParameters;
    default: return undefined;
  }
}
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
      finish_reason: z.literal("stop").optional(),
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

const dashScopeImageUrlSchema = z.string().min(1).max(8_192).transform(
  (value, context) => {
    try {
      const url = new URL(value);
      if (
        url.username !== "" ||
        url.password !== "" ||
        !(
          (url.protocol === "http:" && url.port === "") ||
          (url.protocol === "https:" && (url.port === "" || url.port === "443"))
        )
      ) {
        throw new TypeError("invalid image URL authority");
      }
      return url.protocol === "http:"
        ? value.replace(/^http:/iu, "https:")
        : value;
    } catch {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "DashScope image URL is invalid",
      });
      return z.NEVER;
    }
  },
);

const imageContentSchema = z.object({
  image: dashScopeImageUrlSchema,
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

const qwenImageUsageSchema = z.object({
  input_image_count: tokenCountSchema,
  input_image_type: z.enum(["qima_input_1k", "qima_input_2k"]),
  output_height: z.number().int().positive().max(16_384),
  output_image_count: z.literal(1),
  output_image_type: z.enum(["qima_output_1k", "qima_output_2k"]),
  output_width: z.number().int().positive().max(16_384),
}).strict();

export const dashScopeQwenImageSyncResponseSchema = z.object({
  output: z.object({
    choices: z.array(z.object({
      finish_reason: z.literal("stop"),
      message: z.object({
        content: z.array(z.object({
          image: dashScopeImageUrlSchema,
          type: z.literal("image").optional(),
        }).strict()).length(1),
        role: z.literal("assistant"),
      }).strict(),
    }).strict()).length(1),
    rewrite_status: z.string().min(1).max(256).optional(),
  }).strict(),
  request_id: z.string().min(1).max(256).optional(),
  usage: qwenImageUsageSchema.optional(),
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

const videoUsageDurationSchema = z.number().finite().nonnegative();
const videoUsageSchema = z.object({
  duration: videoUsageDurationSchema.positive(),
  input_video_duration: videoUsageDurationSchema,
  output_video_duration: videoUsageDurationSchema.positive(),
  ratio: z.enum(VIDEO_RATIOS).optional(),
  SR: z.union([z.literal(480), z.literal(720), z.literal(1080)]),
  video_count: z.literal(1),
}).strict().superRefine((usage, context) => {
  const measured = usage.input_video_duration + usage.output_video_duration;
  if (!Number.isFinite(measured) || Math.abs(usage.duration - measured) > 1e-6) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Video usage duration is invalid" });
  }
});

const successfulVideoTaskSchema = z.object({
  output: z.object({
    end_time: z.string().min(1).max(64).optional(),
    orig_prompt: z.string().min(1).max(5_000),
    scheduled_time: z.string().min(1).max(64).optional(),
    submit_time: z.string().min(1).max(64).optional(),
    task_id: z.string().min(1).max(512),
    task_status: z.literal("SUCCEEDED"),
    video_url: z.string().min(1).max(8_192),
  }).strict(),
  request_id: z.string().min(1).max(256).optional(),
  usage: videoUsageSchema,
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
  const parsed = parseAssistantJsonText(text);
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
