import { partnerVideoValidator } from "./partner-video.js";
import { dashScopeQwenVideoModelIds } from "@onepix/domain";
import { readReportedModelId } from "../core/reported-model.js";
import { strictJsonValueSchema, textTokenUsageSchema } from "@onepix/model-ports";
import { parse as parseWithoutDuplicateKeys } from "json-dup-key-validator";
import { z } from "zod";

import {
  createDirectMediaParameterValidator,
  type DirectMediaParameterValidator,
} from "../direct-media/parameters.js";
import { parseAssistantJsonText } from "../core/provider-json.js";
import { happyWanPrimeVideoParameters, happyWanVideoParameters, isHappyWanModelId } from "./happywan.js";
import { canonicalProviderJson } from "../core/canonical-json.js";
import type { ModelDescriptor } from "@onepix/model-ports";

const MAX_PROVIDER_JSON_BYTES = 1024 * 1024;
const MAX_PROVIDER_JSON_DEPTH = 64;

export const dashScopeWan26ImageDimensions = Object.freeze({
  kind: "range" as const,
  multiple: 1,
  min_edge: 1,
  max_edge: 16_384,
  min_pixels: 1280 ** 2,
  max_pixels: 1440 ** 2,
  max_aspect_ratio: 4,
});

export const dashScopeWan27ImageDimensions = Object.freeze({
  ...dashScopeWan26ImageDimensions,
  min_pixels: 768 ** 2,
  max_pixels: 2048 ** 2,
  max_aspect_ratio: 8,
});

const tokenCountSchema = z.number().int().safe().nonnegative();

const dashScopeVisionParameters = createDirectMediaParameterValidator({
  enable_thinking: { default: false, kind: "boolean" },
});
const defaultVisionParameters = createDirectMediaParameterValidator({});

// The multimodal endpoint accepts video only for Kimi K2 and supported Qwen models.
// https://help.aliyun.com/zh/model-studio/kimi-api
// https://help.aliyun.com/zh/model-studio/deepseek-api
export const dashScopeVisionModels = Object.freeze([
  ...dashScopeQwenVideoModelIds.map(id => ({ id, video: true })),
  { id: "glm-5.4", video: false }, { id: "deepseek-v4.1-flash-1214", video: false },
  { id: "deepseek-v4.1-flash", video: false }, { id: "deepseek-v4.1-flash-1017", video: false },
  { id: "kimi-k3.1-pro", video: false }, { id: "kimi-k3", video: false },
  { id: "kimi-k2.7-code", video: true }, { id: "kimi-k2.6", video: true }, { id: "kimi-k2.5", video: true },
]);
const visionById = new Map(dashScopeVisionModels.map(model => [model.id, model]));
export function dashScopeVisionInputRoles(modelId: string) {
  const entry = visionById.get(modelId);
  if (!entry) throw new TypeError("Unknown DashScope vision model");
  return entry.video ? ["reference_image", "reference_video"] as const : ["reference_image"] as const;
}
const dashScopeLegacyImageParameters = createDirectMediaParameterValidator({
  watermark: { default: false, kind: "boolean" },
});
const dashScopeWan27ImageParameters = createDirectMediaParameterValidator({
  thinking_mode: { default: true, kind: "boolean" },
  watermark: { default: false, kind: "boolean" },
});

// https://docs.bailian.console.aliyun.com/zh/model-studio/qwen-image-generation-and-editing-api-reference
export const dashScopeQwenImageDimensions = Object.freeze({
  ...dashScopeWan27ImageDimensions,
  min_pixels: 512 ** 2,
});
export const dashScopeQwenImageMaxBytes = 10 * 1024 ** 2;
const qwenImageFields = {
  enable_thinking: { default: true, kind: "boolean" },
  prompt_extend: { default: true, kind: "boolean" },
  prompt_extend_mode: { default: "direct", kind: "enum", values: ["direct", "agent"] },
  seed: { kind: "integer", maximum: 2_147_483_647, minimum: 0 },
  watermark: { default: false, kind: "boolean" },
} as const;
const qwenImage21 = Object.freeze({ maxReferences: 10, parameters: createDirectMediaParameterValidator(qwenImageFields) });
const qwenImage30 = Object.freeze({
  maxReferences: 3,
  parameters: createDirectMediaParameterValidator({
    ...qwenImageFields,
    negative_prompt: { kind: "string", maximum_length: 20_000, minimum_length: 0 },
  }),
});
const qwenImages = new Map<string, typeof qwenImage21 | typeof qwenImage30>([
  ["qwen-image-3.0-pro", qwenImage30],
  ["qwen-image-3.0", qwenImage30],
  ["qwen-image-2.1-pro", qwenImage21],
  ["qwen-image-2.1-turbo", qwenImage21],
]);
export const dashScopeQwenImageIds = Object.freeze([...qwenImages.keys()]);
export function dashScopeQwenImage(modelId: string) {
  return qwenImages.get(modelId);
}
export function dashScopeImageModelVersion(modelId: string): string {
  return qwenImages.has(modelId) ? "provider-managed" : "2026-01-01";
}

export function dashScopeImageParameterValidator(
  modelId: string,
): DirectMediaParameterValidator | undefined {
  switch (modelId) {
    case "wan2.6-t2i": return dashScopeLegacyImageParameters;
    case "wan2.7-image":
    case "wan2.7-image-pro": return dashScopeWan27ImageParameters;
    default: return dashScopeQwenImage(modelId)?.parameters;
  }
}

export function dashScopeVisionParameterValidator(
  modelId: string,
): DirectMediaParameterValidator | undefined {
  if (!visionById.has(modelId)) return undefined;
  return modelId.startsWith("qwen") ? dashScopeVisionParameters : defaultVisionParameters;
}

export function dashScopeVisionModelVersion(modelId: string): string | undefined {
  if (!visionById.has(modelId)) return undefined;
  return modelId.match(/(\d{4}-\d{2}-\d{2})$/u)?.[1] ?? "provider-managed";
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

const wan3VideoParameters = createDirectMediaParameterValidator({
  audio: { default: true, kind: "boolean" },
  duration: { default: 5, kind: "enum", values: [-1, ...Array.from({ length: 29 }, (_, i) => i + 2)] },
  prompt_extend: { default: true, kind: "boolean" },
  ratio: { default: "adaptive", kind: "enum", values: ["adaptive", "21:9", ...VIDEO_RATIOS] },
  resolution: { default: "1080P", kind: "enum", values: ["480P", "720P", "1080P"] },
  seed: { kind: "integer", minimum: -1, maximum: 2_147_483_647 },
  watermark: { default: false, kind: "boolean" },
});

export function dashScopeVideoParameterValidator(
  modelId: string, pinnedSchema?: ModelDescriptor["parameter_schema"],
): DirectMediaParameterValidator | undefined {
  if (modelId === "happywan-prime") {
    // Existing accepted jobs are bound to the original schema digest.
    return pinnedSchema && canonicalProviderJson(pinnedSchema) === canonicalProviderJson(happyWanVideoParameters.parameter_schema)
      ? happyWanVideoParameters : happyWanPrimeVideoParameters;
  }
  if (isHappyWanModelId(modelId)) return happyWanVideoParameters;
  switch (modelId) {
    case "wan3.0-video":
    case "wan3.0-video-prime": return wan3VideoParameters;
    case "wan2.6-i2v": return legacyVideoParameters;
    case "wan2.7-i2v":
    case "wan2.7-i2v-2026-04-25": return wan27I2vParameters;
    case "wan2.7-r2v":
    case "wan2.7-r2v-2026-06-12":
    case "wan2.7-t2v":
    case "wan2.7-t2v-2026-06-12": return wan27T2vAndR2vParameters;
    case "wan2.7-videoedit": return wan27VideoEditParameters;
    default: return partnerVideoValidator(modelId);
  }
}
const usageSchema = z.object({
  input_tokens: tokenCountSchema,
  output_tokens: tokenCountSchema,
  total_tokens: tokenCountSchema.optional(),
}).superRefine((usage, context) => {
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
  model: z.unknown().transform(readReportedModelId).optional(),
  usage: usageSchema.optional().catch(undefined),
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

// Usage, dimensions and timing reports are optional. Delivery depends on the
// actual image, provider completion discriminators and original task identity.
const noImageFailure = {
  error: z.null().optional(),
  code: z.union([z.null(), z.literal("")]).optional(),
};
const imageEnvelope = {
  ...noImageFailure,
  status_code: z.number().int().min(200).max(299).optional(),
  model: z.unknown().optional(),
};
export const dashScopeImageSyncResponseSchema = z.object({
  ...imageEnvelope,
  output: z.object({
    ...noImageFailure,
    choices: z.array(imageChoiceSchema).length(1),
    finished: z.literal(true),
  }),
});

const qwenImageChoices = z.array(imageChoiceSchema.extend({
  message: imageChoiceSchema.shape.message.extend({
    content: z.array(imageContentSchema.extend({ type: z.literal("image").optional() })).length(1),
  }),
})).length(1);
export const dashScopeQwenImageSyncResponseSchema = z.object({
  ...imageEnvelope,
  output: z.object({
    ...noImageFailure,
    choices: qwenImageChoices,
  }),
});

const imageTaskId = z.string().min(1).max(512);
export const dashScopeImageAsyncAcceptedResponseSchema = z.object({
  ...imageEnvelope,
  output: z.object({ ...noImageFailure, task_id: imageTaskId, task_status: z.literal("PENDING") }),
});

// Qwen signals completion by task_status. Wan also requires finished=true.
const imageAsyncPollResponse = (qwen: boolean) => z.object({
  ...imageEnvelope,
  output: z.discriminatedUnion("task_status", [
    z.object({
      ...noImageFailure,
      task_id: imageTaskId, task_status: z.enum(["PENDING", "RUNNING"]), finished: z.literal(false).optional(),
    }),
    z.object({
      ...noImageFailure,
      choices: qwen ? qwenImageChoices : z.array(imageChoiceSchema).length(1),
      finished: qwen ? z.literal(true).optional() : z.literal(true),
      task_id: imageTaskId, task_status: z.literal("SUCCEEDED"),
    }),
    z.object({
      task_id: imageTaskId, task_status: z.literal("FAILED"),
      code: z.string().min(1).max(256), message: z.string().min(1).max(4096),
    }),
    z.object({ task_id: imageTaskId, task_status: z.enum(["CANCELED", "UNKNOWN"]) }),
  ]),
});

export const dashScopeImageAsyncPollResponseSchema = imageAsyncPollResponse(false);
export const dashScopeQwenImageAsyncPollResponseSchema = imageAsyncPollResponse(true);

export const dashScopeImageCancelResponseSchema = z.object({
  model: z.unknown().optional(),
  request_id: z.string().min(1).max(256),
}).strict();

const videoEnvelope = {
  code: z.union([z.null(), z.literal("")]).optional(),
  status_code: z.number().int().min(200).max(299).optional(),
  model: z.unknown().optional(),
};
const videoTaskId = z.string().min(1).max(512);
export const dashScopeVideoAsyncAcceptedResponseSchema = z.object({
  ...videoEnvelope,
  output: z.object({ task_id: videoTaskId, task_status: z.literal("PENDING") }),
});

export const dashScopeVideoAsyncPollResponseSchema = z.object({
  ...videoEnvelope,
  output: z.discriminatedUnion("task_status", [
    z.object({ task_id: videoTaskId, task_status: z.enum(["PENDING", "RUNNING"]) }),
    z.object({
      task_id: videoTaskId,
      task_status: z.literal("SUCCEEDED"),
      code: z.union([z.null(), z.literal("")]).optional(),
      model: z.unknown().optional(),
      video_url: z.string().min(1).max(8_192),
      watermark_video_url: z.unknown().optional(),
      last_frame_url: z.unknown().optional(),
    }),
    z.object({ task_id: videoTaskId, task_status: z.literal("FAILED"), code: z.unknown().optional() }),
    z.object({ task_id: videoTaskId, task_status: z.enum(["CANCELED", "UNKNOWN"]) }),
  ]),
});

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
