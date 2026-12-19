import { dashScopeQwenVideoModelIds } from "@onepix/domain";
import type { SafeProviderProfileV4 } from "@onepix/model-ports";

import {
  llmBindingKey,
  llmProtocolBindingSchema,
  snapshotLlmBindingProfileIdentity,
  type LlmProtocolBinding,
} from "./binding.js";

// Reviewed direct Model Studio deployments shared by the two chat interfaces.
// Availability still depends on the workspace and region, so the list stays editable.
export const BAILIAN_CHAT_MODELS = Object.freeze([
  "qwen-plus", ...dashScopeQwenVideoModelIds, "qwen3.8-2.4t-a95b",
  "qwen3.7-max", "qwen3.7-max-2026-05-20", "qwen3-max", "qwen-max",
  "qwen-flash", "qwen3-coder-plus", "qwen3-coder-flash",
  "deepseek-v4.1-flash", "deepseek-v4.1-flash-1214", "deepseek-v4.1-flash-1017",
  "deepseek-v4-pro", "deepseek-v4-pro-0813", "deepseek-v4-flash-0731",
  "kimi-k3.1-pro", "kimi-k3", "kimi-k2.7-code", "kimi-k2.6", "kimi-k2.5",
  "glm-5.4", "glm-5.3", "glm-5.2", "glm-5.1", "MiniMax/MiniMax-M4",
]);

const definitions = [
  binding("aihubmix", "bearer", "/v1", "/chat/completions", "openai-chat", { kind: "bearer" }, "fixed-https", "/models"),
  binding("aimlapi", "bearer", "/v1", "/chat/completions", "openai-chat", { kind: "bearer" }, "fixed-https", null),
  binding("alibaba-qwen", "bearer", "/compatible-mode/v1", "/chat/completions", "openai-chat", { kind: "bearer" }, "fixed-https", null),
  binding("azure-openai", "api-key", "/openai/v1", "/chat/completions", "azure-openai-v1", { kind: "header-api-key", name: "api-key" }, "resource-https", "/models"),
  binding("cloudflare-workers-ai", "bearer", "/client/v4/accounts", "/ai/v1/chat/completions", "cloudflare-openai", { kind: "bearer" }, "resource-https", null),
  binding("deepseek", "bearer", "", "/chat/completions", "openai-chat", { kind: "bearer" }, "fixed-https", "/models"),
  binding("evolink", "bearer", "/v1", "/chat/completions", "openai-chat", { kind: "bearer" }, "fixed-https", null),
  binding("google-gemini", "api-key", "/v1beta/openai", "/chat/completions", "openai-chat", { kind: "header-api-key", name: "x-goog-api-key" }, "fixed-https", "/models"),
  binding("groq", "bearer", "/openai/v1", "/chat/completions", "openai-chat", { kind: "bearer" }, "fixed-https", "/models"),
  binding("litellm-proxy", "optional-bearer", "/v1", "/chat/completions", "openai-chat", { kind: "bearer" }, "https-or-loopback", null, "reject"),
  binding("minimax", "bearer", "/v1", "/chat/completions", "openai-chat", { kind: "bearer" }, "fixed-https", "/models"),
  binding("modelscope", "bearer", "/v1", "/chat/completions", "openai-chat", { kind: "bearer" }, "fixed-https", null),
  binding("moonshot", "bearer", "/v1", "/chat/completions", "openai-chat", { kind: "bearer" }, "fixed-https", "/models"),
  binding("ollama", "none", "/v1", "/chat/completions", "openai-chat", null, "loopback", "/models", "reject"),
  binding("oneapi", "optional-bearer", "/v1", "/chat/completions", "openai-chat", { kind: "bearer" }, "https-or-loopback", null, "reject"),
  binding("openai", "bearer", "/v1", "/chat/completions", "openai-chat", { kind: "bearer" }, "fixed-https", "/models"),
  binding("pollinations", "bearer", "/v1", "/chat/completions", "openai-chat", { kind: "bearer" }, "fixed-https", "/models"),
  binding("volcengine-ark", "bearer", "/api/v3", "/chat/completions", "openai-chat", { kind: "bearer" }, "fixed-https", null),
  binding("xai", "bearer", "/v1", "/chat/completions", "openai-chat", { kind: "bearer" }, "fixed-https", "/models"),
  binding("xiaomi-mimo", "api-key", "/v1", "/chat/completions", "openai-chat", { kind: "header-api-key", name: "api-key" }, "fixed-https", "/models"),
] as const;

const bindings = Object.freeze(definitions.map((definition) =>
  llmProtocolBindingSchema.parse(definition)
));
// Combined media/text suppliers have a pinned text binding, but are not generic
// text-only templates. Keep that distinction at the catalog boundary.
const arkAgentPlanBinding = llmProtocolBindingSchema.parse(binding(
  "volcengine-agent-plan", "bearer", "/api/plan/v3", "/chat/completions", "openai-chat", { kind: "bearer" }, "fixed-https", null, "reject",
));
const bindingsByKey = new Map(bindings.map((binding) => [
  llmBindingKey(binding.template_id, binding.template_version),
  binding,
]));

export function listLlmProtocolBindings(): readonly LlmProtocolBinding[] {
  return bindings;
}

export function llmProtocolBindingForProfile(
  profile: Pick<SafeProviderProfileV4, "template_id" | "template_version">,
): LlmProtocolBinding {
  const identity = snapshotLlmBindingProfileIdentity(profile);
  if (identity.template_id === "volcengine-agent-plan" && identity.template_version === 1) return arkAgentPlanBinding;
  let key: string;
  try {
    key = llmBindingKey(identity.template_id, identity.template_version);
  } catch {
    throw unknownBinding();
  }
  const binding = bindingsByKey.get(key);
  if (binding === undefined) throw unknownBinding();
  return binding;
}

function binding(
  providerId: string,
  auth: LlmProtocolBinding["auth"],
  basePath: string,
  chatPath: string,
  codec: LlmProtocolBinding["codec"],
  credentialPlacement: LlmProtocolBinding["credential_placement"],
  endpointPolicy: LlmProtocolBinding["endpoint_policy"],
  modelsPath: string | null,
  redirectPolicy?: LlmProtocolBinding["redirect_policy"],
): LlmProtocolBinding {
  return {
    auth,
    base_path: basePath,
    chat_path: chatPath,
    codec,
    credential_placement: credentialPlacement,
    endpoint_policy: endpointPolicy,
    models_path: modelsPath,
    provider_id: providerId,
    ...(redirectPolicy === undefined ? {} : { redirect_policy: redirectPolicy }),
    stream: false,
    template_id: providerId,
    template_version: 1,
  };
}

function unknownBinding(): TypeError {
  return new TypeError("Unknown LLM binding identity");
}
