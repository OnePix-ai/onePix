import {
  MAX_TEXT_GENERATION_IMAGES,
  ProviderOperationError,
  TextGenerationImagesUnavailableError,
  visionAnalysisRequestSchema,
  visionAnalysisResultSchema,
  type ModelDescriptor,
  type SafeProviderProfileV4,
  type TextGenerationPort,
  type VisionAnalysisPort,
} from "@onepix/model-ports";
import { textJsonExecutionAllowed } from "../capabilities/evidence.js";
import { createProviderFailure } from "../core/failure.js";
import { parseAssistantJsonText } from "../core/provider-json.js";
import {
  createDirectMediaModelBinding,
  createDirectMediaParameterValidator,
  createDirectMediaProtocolBinding,
  type DirectMediaModelBinding,
} from "../direct-media/index.js";
import { chatVisionParameters } from "../direct-media/parameters.js";
import type { LlmProtocolBinding } from "./binding.js";
import { usesDashScopeChat } from "./bailian.js";

const planParameters = createDirectMediaParameterValidator({});

export function createChatVisionBinding(
  profile: SafeProviderProfileV4,
  model: ModelDescriptor,
  binding: LlmProtocolBinding,
): DirectMediaModelBinding {
  if (!model.capabilities.includes("text") || !model.capabilities.includes("vision") ||
      !model.input_modalities.includes("image") || !model.verified || model.catalog_status === "pending" ||
      model.vision_override === false) {
    throw new TypeError("Invalid chat vision model");
  }
  const plan = profile.template_id === "volcengine-agent-plan";
  return createDirectMediaModelBinding({
    model, profile_id: profile.profile_id, parameters: plan ? planParameters : chatVisionParameters,
    protocol: createDirectMediaProtocolBinding({
      adapter: profile.adapter, capability: "vision", input_roles: ["reference_image"], model_id: model.model_id,
      model_version: model.version, provider_id: profile.provider_id, operation: plan ? "ark-agent-plan-vision" : "llm-vision",
      output_policy: "none", protocol: usesDashScopeChat(profile) ? "dashscope-multimodal" : binding.codec,
      submission: "synchronous", supports_cancel: false, version: "1.0.0",
    }),
  });
}

/** Use the same credential, image resolver, byte budget and deadline as Agent chat. */
export function createChatVisionPort(
  profile: SafeProviderProfileV4,
  model: ModelDescriptor,
  chat: TextGenerationPort,
): VisionAnalysisPort {
  return {
    async analyze(value, signal) {
      const { inputs, ...request } = visionAnalysisRequestSchema.parse(value);
      const failure = (code: "CAPABILITY_UNAVAILABLE" | "OUTPUT_INVALID") =>
        new ProviderOperationError(createProviderFailure({
          adapter: profile.adapter, provider_id: profile.provider_id, model_id: model.model_id,
          correlation_id: request.correlation_id, code, retryable: false,
          phase: code === "OUTPUT_INVALID" ? "decode" : "configure",
          detail: code === "OUTPUT_INVALID" ? "Invalid vision response" : "This vision request requires supported image inputs",
        }));
      if (!chat.generateWithImages || inputs.length > MAX_TEXT_GENERATION_IMAGES || inputs.some(input => input.kind !== "image")) {
        throw failure("CAPABILITY_UNAVAILABLE");
      }
      const promptJson = request.response_format === "json" && !textJsonExecutionAllowed(profile, model, request);
      const result = await chat.generateWithImages({
        ...request, images: inputs.map(input => input.resource),
        ...(promptJson && {
          prompt: request.prompt + "\nReturn only valid JSON in the requested structure, without surrounding prose.",
          response_format: "text" as const,
        }),
      }, signal).catch(error => {
        if (error instanceof TextGenerationImagesUnavailableError) throw failure("CAPABILITY_UNAVAILABLE");
        throw error;
      });
      try {
        return visionAnalysisResultSchema.parse({
          adapter: result.adapter, response_format: request.response_format,
          response: promptJson && result.response_format === "text" ? parseAssistantJsonText(result.response) : result.response,
          diagnostics: result.diagnostics, usage: result.usage, reported_model_id: result.reported_model_id,
        });
      } catch {
        throw failure("OUTPUT_INVALID");
      }
    },
  };
}
