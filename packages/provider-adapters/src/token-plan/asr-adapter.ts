import type { ModelDescriptor } from "@onepix/model-ports";
import { canonicalProviderJson } from "../core/canonical-json.js";
import { MultimodalAsrAdapter, type DashScopeAsrAdapterDependencies } from "../dashscope/asr-adapter.js";
import { buildFlashAsrRequest } from "../dashscope/asr-codec.js";
import { parseTokenPlanAsrResponse, validateTokenPlanAsrContext } from "./asr-codec.js";
import { tokenPlanModelBindingForDescriptor } from "./catalog.js";
import { assertTokenPlanProfile } from "./chat-request.js";

export type TokenPlanAsrAdapterDependencies = DashScopeAsrAdapterDependencies;

export class TokenPlanAsrAdapter extends MultimodalAsrAdapter {
  constructor(
    profileValue: unknown,
    modelValue: ModelDescriptor,
    dependencies: TokenPlanAsrAdapterDependencies,
  ) {
    try {
      const profile = assertTokenPlanProfile(profileValue);
      const binding = tokenPlanModelBindingForDescriptor(modelValue);
      if (
        !profile.models.some((model) =>
          canonicalProviderJson(model) === canonicalProviderJson(modelValue)
        ) ||
        !modelValue.capabilities.includes("transcription") ||
        !binding.capabilities.includes("transcription") ||
        canonicalProviderJson(binding.input_modalities) !==
          canonicalProviderJson(["audio"]) ||
        canonicalProviderJson(binding.output_modalities) !==
          canonicalProviderJson(["text"]) ||
        canonicalProviderJson(binding.protocols) !==
          canonicalProviderJson(["dashscope-multimodal-generation"])
      ) throw invalidAdapter();
      super(profile, modelValue, dependencies, {
        build: buildFlashAsrRequest,
        parse: parseTokenPlanAsrResponse,
        validateContext: validateTokenPlanAsrContext,
        maxDecodedBytes: 10 * 1024 * 1024,
      });
    } catch {
      throw invalidAdapter();
    }
  }
}

function invalidAdapter(): TypeError {
  return new TypeError("Token Plan ASR adapter configuration is invalid");
}
