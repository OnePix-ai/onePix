import {
  llmProtocolBindingSchema,
  type LlmProtocolBinding,
} from "./binding.js";

export const openAiCompatibleLlmBinding: LlmProtocolBinding =
  llmProtocolBindingSchema.parse({
    auth: "bearer",
    base_path: "/v1",
    chat_path: "/chat/completions",
    codec: "openai-chat",
    credential_placement: { kind: "bearer" },
    endpoint_policy: "https-or-loopback",
    models_path: "/models",
    provider_id: "openai-compatible",
    stream: false,
    template_id: "openai-compatible",
    template_version: 1,
  });
