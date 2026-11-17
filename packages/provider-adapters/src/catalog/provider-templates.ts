import {
  providerTemplateIdSchema,
  providerTemplateSchema,
  providerRequestTimeoutPolicy,
  type ModelDescriptor,
  type ProviderTemplate,
  type ProviderTemplateId,
} from "@onepix/model-ports";

import {
  dashScopeImageParameterValidator,
  dashScopeVideoParameterValidator,
  dashScopeVisionParameterValidator,
} from "../dashscope/schemas.js";
import { klingVideoParameterValidator } from "../kling/schemas.js";
import { openAiImageParameterValidator } from "../openai-image/schemas.js";
import {
  seedanceVideoParameterValidator,
  seedreamImageParameterValidator,
} from "../volcengine-ark/schemas.js";
import {
  type LlmProtocolBinding,
} from "../llm/binding.js";
import { listLlmProtocolBindings } from "../llm/catalog.js";
import type { DirectTtsProtocolBinding } from "../tts/binding.js";
import { listTtsProviderBindings } from "../tts/catalog.js";
import { tokenPlanPersonalTemplate } from "../token-plan/catalog.js";
import { arkAgentPlanTemplate } from "../ark-agent-plan/catalog.js";
import { waveSpeedTemplate } from "../wavespeed/catalog.js";

const BUILT_IN_VERSION = "1.0.0";
const TEMPLATE_VERSION = 1;
const DEFAULT_INVOCATION_SCOPES = ["agent-interactive", "direct"] as const;
const DEFAULT_LIMITS = {
  concurrency: 2,
  connect_timeout_ms: 5_000,
  first_byte_timeout_ms: providerRequestTimeoutPolicy.default_ms,
  idle_timeout_ms: providerRequestTimeoutPolicy.default_ms,
  max_attempts: 3,
  retry_base_delay_ms: 250,
  retry_max_delay_ms: 5_000,
  total_timeout_ms: providerRequestTimeoutPolicy.default_ms,
} as const;

const EDITABLE_EXECUTION_LIMITS = [
  { kind: "integer", maximum: 64, minimum: 1, name: "concurrency" },
  {
    kind: "integer",
    maximum: providerRequestTimeoutPolicy.max_ms,
    minimum: 30_000,
    name: "total_timeout_ms",
  },
] as const satisfies ProviderTemplate["editable_fields"];

function model(
  adapter: ModelDescriptor["adapter"],
  providerId: string,
  modelId: string,
  version: string,
  capability: ModelDescriptor["capabilities"][number],
  inputModalities: ModelDescriptor["input_modalities"],
  outputModalities: ModelDescriptor["output_modalities"],
  parameterSchema: ModelDescriptor["parameter_schema"],
  verified: boolean,
): ModelDescriptor {
  return {
    adapter,
    capabilities: [capability],
    input_modalities: inputModalities,
    model_id: modelId,
    output_modalities: outputModalities,
    parameter_schema: parameterSchema,
    provider_id: providerId,
    verified,
    version,
  };
}

function requiredParameterSchema(
  validator: { readonly parameter_schema: ModelDescriptor["parameter_schema"] } | undefined,
): ModelDescriptor["parameter_schema"] {
  if (validator === undefined) {
    throw new TypeError("Built-in provider parameter schema is unavailable");
  }
  return validator.parameter_schema;
}

function comfyUiTemplate(): ProviderTemplate {
  const adapter = { id: "comfyui", version: BUILT_IN_VERSION } as const;
  return providerTemplateSchema.parse({
    capabilities: ["speech", "workflow"],
    display_name: "Local ComfyUI",
    editable_fields: [
      ...EDITABLE_EXECUTION_LIMITS,
      { kind: "origin", name: "origin" },
      {
        default: "http",
        kind: "enum",
        name: "progress",
        options: ["http", "websocket"],
      },
    ],
    invocation_scopes: DEFAULT_INVOCATION_SCOPES,
    profile_defaults: {
      adapter,
      credential_kind: "none",
      enabled: false,
      endpoint: {
        kind: "comfyui-local",
        origin: "http://127.0.0.1:8188",
        progress: "http",
        proxy: null,
      },
      limits: { ...DEFAULT_LIMITS, concurrency: 1 },
      models: [{
        adapter,
        capabilities: ["speech", "workflow"],
        input_modalities: ["text", "image", "audio", "video"],
        model_id: "workflow-runtime",
        output_modalities: ["image", "audio", "video"],
        parameter_schema: {},
        provider_id: "comfyui.local",
        verified: false,
        version: BUILT_IN_VERSION,
      }],
      result_origins: [],
    },
    provider_id: "comfyui.local",
    template_id: "comfyui-local",
    template_version: TEMPLATE_VERSION,
  });
}

function dashScopeTemplate(): ProviderTemplate {
  const adapter = { id: "dashscope-media", version: BUILT_IN_VERSION } as const;
  const dashScopeModel = (
    modelId: string,
    version: string,
    capability: "image" | "video" | "vision",
    inputModalities: ModelDescriptor["input_modalities"],
    outputModalities: ModelDescriptor["output_modalities"],
    parameterSchema: ModelDescriptor["parameter_schema"],
  ): ModelDescriptor => model(
    adapter,
    "dashscope",
    modelId,
    version,
    capability,
    inputModalities,
    outputModalities,
    parameterSchema,
    true,
  );
  const image = (
    modelId: "wan2.6-t2i" | "wan2.7-image" | "wan2.7-image-pro",
    inputModalities: ModelDescriptor["input_modalities"],
  ): ModelDescriptor => dashScopeModel(
    modelId,
    "2026-01-01",
    "image",
    inputModalities,
    ["image"],
    requiredParameterSchema(dashScopeImageParameterValidator(modelId)),
  );
  const video = (
    modelId: string,
    version: string,
    inputModalities: ModelDescriptor["input_modalities"],
  ): ModelDescriptor => dashScopeModel(
    modelId,
    version,
    "video",
    inputModalities,
    ["video"],
    requiredParameterSchema(dashScopeVideoParameterValidator(modelId)),
  );
  return providerTemplateSchema.parse({
    capabilities: ["vision", "image", "video"],
    display_name: "DashScope Direct Media",
    editable_fields: EDITABLE_EXECUTION_LIMITS,
    invocation_scopes: DEFAULT_INVOCATION_SCOPES,
    profile_defaults: {
      adapter,
      credential_kind: "bearer",
      enabled: false,
      endpoint: {
        kind: "https",
        origin: "https://dashscope.aliyuncs.com",
        proxy: null,
      },
      limits: DEFAULT_LIMITS,
      models: [
        dashScopeModel(
          "qwen3.5-plus-2026-02-15",
          "2026-02-15",
          "vision",
          ["text", "image", "video"],
          ["text", "json"],
          requiredParameterSchema(
            dashScopeVisionParameterValidator("qwen3.5-plus-2026-02-15"),
          ),
        ),
        image("wan2.6-t2i", ["text"]),
        image("wan2.7-image", ["text", "image"]),
        image("wan2.7-image-pro", ["text", "image"]),
        video("wan2.6-i2v", "2026-01-01", ["text", "image", "video", "audio"]),
        video("wan2.7-i2v-2026-04-25", "2026-04-25", ["text", "image", "video", "audio"]),
        video("wan2.7-r2v-2026-06-12", "2026-06-12", ["text", "image", "video", "audio"]),
        video("wan2.7-t2v-2026-06-12", "2026-06-12", ["text", "audio"]),
        video("wan2.7-videoedit", "2026-01-01", ["text", "image", "video", "audio"]),
      ],
      result_origins: [
        "https://dashscope-result.oss-cn-hangzhou.aliyuncs.com",
      ],
    },
    provider_id: "dashscope",
    template_id: "dashscope-media",
    template_version: TEMPLATE_VERSION,
  });
}

function edgeSpeechTemplate(): ProviderTemplate {
  const adapter = { id: "edge-speech", version: BUILT_IN_VERSION } as const;
  return providerTemplateSchema.parse({
    capabilities: ["speech"],
    display_name: "Edge Speech",
    editable_fields: EDITABLE_EXECUTION_LIMITS,
    invocation_scopes: DEFAULT_INVOCATION_SCOPES,
    profile_defaults: {
      adapter,
      credential_kind: "none",
      enabled: false,
      endpoint: {
        kind: "edge-speech",
        origin: "https://speech.platform.bing.com",
        proxy: null,
      },
      limits: { ...DEFAULT_LIMITS, concurrency: 1 },
      models: [model(
        adapter,
        "edge-speech",
        "edge-read-aloud",
        BUILT_IN_VERSION,
        "speech",
        ["text"],
        ["audio"],
        {},
        true,
      )],
      result_origins: [],
    },
    provider_id: "edge-speech",
    template_id: "edge-speech",
    template_version: TEMPLATE_VERSION,
  });
}

interface DirectTtsTemplateMetadata {
  readonly credentialKind: ProviderTemplate["profile_defaults"]["credential_kind"];
  readonly displayName: string;
  readonly endpoint: ProviderTemplate["profile_defaults"]["endpoint"];
  readonly fields?: ProviderTemplate["editable_fields"];
  readonly modelId: string;
}

const DIRECT_TTS_ADAPTER = { id: "direct-tts", version: BUILT_IN_VERSION } as const;
const directTtsTemplateMetadata: Readonly<Record<string, DirectTtsTemplateMetadata>> =
  Object.freeze({
    "azure-ai-speech": {
      credentialKind: "api-key",
      displayName: "Azure AI Speech",
      endpoint: {
        kind: "https",
        origin: "https://replace-me.tts.speech.microsoft.com",
        proxy: null,
      },
      fields: [{
        endpoint_policy: "single-label-https-suffix",
        hostname_suffixes: ["tts.speech.microsoft.com"],
        kind: "origin",
        name: "origin",
        placeholder: "https://replace-me.tts.speech.microsoft.com",
      }],
      modelId: "azure-neural-tts",
    },
    "chatterbox-local": {
      credentialKind: "none",
      displayName: "Chatterbox Local",
      endpoint: {
        kind: "local-http",
        origin: "http://127.0.0.1:5001",
        proxy: null,
      },
      fields: [{ kind: "origin", name: "origin" }],
      modelId: "chatterbox",
    },
    elevenlabs: {
      credentialKind: "api-key",
      displayName: "ElevenLabs",
      endpoint: {
        kind: "https",
        origin: "https://api.elevenlabs.io",
        proxy: null,
      },
      modelId: "eleven_multilingual_v2",
    },
    "google-gemini-tts": {
      credentialKind: "api-key",
      displayName: "Google Gemini TTS",
      endpoint: {
        kind: "https",
        origin: "https://generativelanguage.googleapis.com",
        proxy: null,
      },
      modelId: "gemini-3.1-flash-tts-preview",
    },
    "minimax-tts": {
      credentialKind: "bearer",
      displayName: "MiniMax TTS",
      endpoint: {
        kind: "https",
        origin: "https://api.minimax.io",
        proxy: null,
      },
      fields: [{
        kind: "origin",
        name: "origin",
        options: [
          "https://api-bj.minimaxi.com",
          "https://api-uw.minimax.io",
          "https://api.minimax.io",
          "https://api.minimaxi.com",
        ],
      }],
      modelId: "speech-2.8-hd",
    },
    "siliconflow-speech": {
      credentialKind: "bearer",
      displayName: "SiliconFlow Speech",
      endpoint: {
        kind: "https",
        origin: "https://api.siliconflow.cn",
        proxy: null,
      },
      modelId: "fnlp/MOSS-TTSD-v0.5",
    },
    "xiaomi-mimo-tts": {
      credentialKind: "api-key",
      displayName: "Xiaomi MiMo TTS",
      endpoint: {
        kind: "https",
        origin: "https://api.xiaomimimo.com",
        proxy: null,
      },
      modelId: "mimo-v2.5-tts",
    },
  });

function directTtsTemplate(binding: DirectTtsProtocolBinding): ProviderTemplate {
  const metadata = directTtsTemplateMetadata[binding.provider_id];
  if (metadata === undefined) {
    throw new TypeError("Direct TTS template metadata is unavailable");
  }
  return providerTemplateSchema.parse({
    capabilities: ["speech"],
    display_name: metadata.displayName,
    editable_fields: [
      ...EDITABLE_EXECUTION_LIMITS,
      {
        default: binding.base_path,
        kind: "enum",
        name: "base_path",
        options: [binding.base_path],
      },
      ...(metadata.fields ?? []),
      { kind: "model-id", name: "model_id" },
    ],
    invocation_scopes: DEFAULT_INVOCATION_SCOPES,
    profile_defaults: {
      adapter: DIRECT_TTS_ADAPTER,
      credential_kind: metadata.credentialKind,
      enabled: false,
      endpoint: metadata.endpoint,
      limits: { ...DEFAULT_LIMITS, concurrency: 1 },
      models: [model(
        DIRECT_TTS_ADAPTER,
        binding.provider_id,
        metadata.modelId,
        "provider-managed",
        "speech",
        ["text"],
        ["audio"],
        {},
        true,
      )],
      result_origins: [],
    },
    provider_id: binding.provider_id,
    template_id: binding.template_id,
    template_version: binding.template_version,
  });
}

function klingTemplate(): ProviderTemplate {
  const adapter = { id: "kling-video", version: BUILT_IN_VERSION } as const;
  return providerTemplateSchema.parse({
    capabilities: ["video"],
    display_name: "Kling Video",
    editable_fields: EDITABLE_EXECUTION_LIMITS,
    invocation_scopes: DEFAULT_INVOCATION_SCOPES,
    profile_defaults: {
      adapter,
      credential_kind: "kling-access-secret",
      enabled: false,
      endpoint: {
        kind: "https",
        origin: "https://api-beijing.klingai.com",
        proxy: null,
      },
      limits: DEFAULT_LIMITS,
      models: [model(
        adapter,
        "kling",
        "kling-v3",
        "2026-01-01",
        "video",
        ["text", "image"],
        ["video"],
        klingVideoParameterValidator.parameter_schema,
        true,
      )],
      result_origins: ["https://cdn.klingai.com"],
    },
    provider_id: "kling",
    template_id: "kling-video",
    template_version: TEMPLATE_VERSION,
  });
}

function openAiCompatibleTemplate(): ProviderTemplate {
  const adapter = { id: "openai-compatible", version: BUILT_IN_VERSION } as const;
  return providerTemplateSchema.parse({
    capabilities: ["text"],
    display_name: "OpenAI-compatible Text",
    editable_fields: [
      ...EDITABLE_EXECUTION_LIMITS,
      { kind: "origin", name: "origin" },
      { default: "/v1", kind: "enum", name: "base_path", options: ["/v1"] },
      { kind: "model-id", name: "model_id" },
    ],
    invocation_scopes: DEFAULT_INVOCATION_SCOPES,
    model_catalog: { max_models: 10_000, mode: "refreshable" },
    profile_defaults: {
      adapter,
      credential_kind: "bearer",
      enabled: false,
      endpoint: {
        kind: "https",
        origin: "https://api.openai.com",
        proxy: null,
      },
      limits: DEFAULT_LIMITS,
      models: [model(
        adapter,
        "openai-compatible",
        "gpt-4.1-mini",
        "2025-04-14",
        "text",
        ["text"],
        ["text", "json"],
        {},
        false,
      )],
      result_origins: ["https://api.openai.com"],
    },
    provider_id: "openai-compatible",
    template_id: "openai-compatible",
    template_version: TEMPLATE_VERSION,
  });
}

interface LlmTemplateMetadata {
  readonly credentialKind: ProviderTemplate["profile_defaults"]["credential_kind"];
  readonly credentialRequired?: false;
  readonly displayName: string;
  readonly endpoint: ProviderTemplate["profile_defaults"]["endpoint"];
  readonly fields?: ProviderTemplate["editable_fields"];
}

const LLM_ADAPTER = { id: "llm-text", version: BUILT_IN_VERSION } as const;
const llmTemplateMetadata: Readonly<Record<string, LlmTemplateMetadata>> = Object.freeze({
  aihubmix: remoteLlm("AiHubMix", "https://aihubmix.com", "bearer"),
  aimlapi: remoteLlm("AIMLAPI", "https://api.aimlapi.com", "bearer"),
  "alibaba-qwen": remoteLlm(
    "Alibaba Qwen",
    "https://dashscope-us.aliyuncs.com",
    "bearer",
    [{
      kind: "origin",
      name: "origin",
      options: [
        "https://dashscope.aliyuncs.com",
        "https://dashscope-intl.aliyuncs.com",
        "https://dashscope-us.aliyuncs.com",
      ],
    }],
  ),
  "azure-openai": remoteLlm(
    "Azure OpenAI",
    "https://resource.openai.azure.com",
    "api-key",
    [{
      endpoint_policy: "single-label-https-suffix",
      hostname_suffixes: ["openai.azure.com", "services.ai.azure.com"],
      kind: "origin",
      name: "origin",
      placeholder: "https://resource.openai.azure.com",
    }],
  ),
  "cloudflare-workers-ai": remoteLlm(
    "Cloudflare Workers AI",
    "https://api.cloudflare.com",
    "bearer",
    [{
      default: "replace-with-account-id",
      kind: "single-line",
      maximum: 64,
      minimum: 1,
      name: "account_id",
      placeholder: "replace-with-account-id",
    }],
  ),
  deepseek: remoteLlm("DeepSeek", "https://api.deepseek.com", "bearer"),
  evolink: remoteLlm("EvoLink", "https://direct.evolink.ai", "bearer"),
  "google-gemini": remoteLlm(
    "Google Gemini",
    "https://generativelanguage.googleapis.com",
    "api-key",
  ),
  groq: remoteLlm("Groq", "https://api.groq.com", "bearer"),
  "litellm-proxy": localLlm(
    "LiteLLM Proxy",
    "http://127.0.0.1:4000",
    "bearer",
    "https-or-loopback",
  ),
  minimax: remoteLlm(
    "MiniMax",
    "https://api.minimax.io",
    "bearer",
    [{
      kind: "origin",
      name: "origin",
      options: ["https://api.minimax.io", "https://api.minimaxi.com"],
    }],
  ),
  modelscope: remoteLlm(
    "ModelScope",
    "https://api-inference.modelscope.cn",
    "bearer",
  ),
  moonshot: remoteLlm("Moonshot AI", "https://api.moonshot.ai", "bearer"),
  ollama: localLlm("Ollama", "http://127.0.0.1:11434", "none", "loopback"),
  oneapi: localLlm(
    "OneAPI",
    "http://127.0.0.1:3000",
    "bearer",
    "https-or-loopback",
  ),
  openai: remoteLlm("OpenAI", "https://api.openai.com", "bearer"),
  pollinations: remoteLlm(
    "Pollinations",
    "https://gen.pollinations.ai",
    "bearer",
  ),
  "volcengine-ark": remoteLlm(
    "Volcengine Ark Text",
    "https://ark.cn-beijing.volces.com",
    "bearer",
  ),
  xai: remoteLlm("xAI", "https://api.x.ai", "bearer"),
  "xiaomi-mimo": remoteLlm("Xiaomi MiMo", "https://api.xiaomimimo.com", "api-key"),
});

function remoteLlm(
  displayName: string,
  origin: string,
  credentialKind: LlmTemplateMetadata["credentialKind"],
  fields: ProviderTemplate["editable_fields"] = [],
): LlmTemplateMetadata {
  return {
    credentialKind,
    displayName,
    endpoint: { kind: "https", origin, proxy: null },
    fields,
  };
}

function localLlm(
  displayName: string,
  origin: string,
  credentialKind: LlmTemplateMetadata["credentialKind"],
  endpointPolicy: "https-or-loopback" | "loopback",
): LlmTemplateMetadata {
  return {
    credentialKind,
    ...(credentialKind === "bearer" ? { credentialRequired: false as const } : {}),
    displayName,
    endpoint: { kind: "local-http", origin, proxy: null },
    fields: [{
      ...(endpointPolicy === "https-or-loopback"
        ? { endpoint_policy: "https-or-loopback" as const }
        : {}),
      kind: "origin",
      name: "origin",
    }],
  };
}

function namedLlmTemplate(binding: LlmProtocolBinding): ProviderTemplate {
  const metadata = llmTemplateMetadata[binding.provider_id];
  if (metadata === undefined) throw new TypeError("Named LLM template metadata is unavailable");
  return providerTemplateSchema.parse({
    capabilities: ["text"],
    display_name: metadata.displayName,
    editable_fields: [
      ...EDITABLE_EXECUTION_LIMITS,
      {
        default: binding.base_path,
        kind: "enum",
        name: "base_path",
        options: [binding.base_path],
      },
      ...(metadata.fields ?? []),
      {
        kind: "model-id",
        name: "model_id",
        placeholder: "replace-with-provider-model-id",
      },
    ],
    invocation_scopes: DEFAULT_INVOCATION_SCOPES,
    ...(binding.models_path === null
      ? {}
      : { model_catalog: { max_models: 10_000 as const, mode: "refreshable" as const } }),
    profile_defaults: {
      adapter: LLM_ADAPTER,
      credential_kind: metadata.credentialKind,
      ...(metadata.credentialRequired === false
        ? { credential_required: false as const }
        : {}),
      enabled: false,
      endpoint: metadata.endpoint,
      limits: DEFAULT_LIMITS,
      models: [model(
        LLM_ADAPTER,
        binding.provider_id,
        "replace-with-provider-model-id",
        "provider-managed",
        "text",
        ["text"],
        ["text", "json"],
        {},
        true,
      )],
      result_origins: [],
    },
    provider_id: binding.provider_id,
    template_id: binding.template_id,
    template_version: binding.template_version,
  });
}

function openAiImageTemplate(): ProviderTemplate {
  const adapter = { id: "openai-image", version: BUILT_IN_VERSION } as const;
  return providerTemplateSchema.parse({
    capabilities: ["image"],
    display_name: "OpenAI Image",
    editable_fields: EDITABLE_EXECUTION_LIMITS,
    invocation_scopes: DEFAULT_INVOCATION_SCOPES,
    profile_defaults: {
      adapter,
      credential_kind: "bearer",
      enabled: false,
      endpoint: {
        kind: "https",
        origin: "https://api.openai.com",
        proxy: null,
      },
      limits: DEFAULT_LIMITS,
      models: [model(
        adapter,
        "openai-image",
        "gpt-image-2",
        "2026-04-21",
        "image",
        ["text", "image"],
        ["image"],
        openAiImageParameterValidator.parameter_schema,
        true,
      )],
      result_origins: [],
    },
    provider_id: "openai-image",
    template_id: "openai-image",
    template_version: TEMPLATE_VERSION,
  });
}

function runningHubTemplate(): ProviderTemplate {
  const adapter = { id: "runninghub", version: BUILT_IN_VERSION } as const;
  return providerTemplateSchema.parse({
    capabilities: ["workflow"],
    display_name: "RunningHub Workflows",
    editable_fields: EDITABLE_EXECUTION_LIMITS,
    invocation_scopes: DEFAULT_INVOCATION_SCOPES,
    profile_defaults: {
      adapter,
      credential_kind: "bearer",
      enabled: false,
      endpoint: {
        kind: "https",
        origin: "https://www.runninghub.cn",
        proxy: null,
      },
      limits: { ...DEFAULT_LIMITS, concurrency: 4 },
      models: [{
        adapter,
        capabilities: ["workflow"],
        input_modalities: ["text", "image", "audio", "video"],
        model_id: "workflow-runtime",
        output_modalities: ["image", "audio", "video"],
        parameter_schema: {},
        provider_id: "runninghub",
        verified: false,
        version: BUILT_IN_VERSION,
      }],
      result_origins: ["https://www.runninghub.cn"],
    },
    provider_id: "runninghub",
    template_id: "runninghub",
    template_version: TEMPLATE_VERSION,
  });
}

function volcengineArkTemplate(): ProviderTemplate {
  const adapter = {
    id: "volcengine-ark-media",
    version: BUILT_IN_VERSION,
  } as const;
  return providerTemplateSchema.parse({
    capabilities: ["image", "video"],
    display_name: "Volcengine Ark",
    editable_fields: EDITABLE_EXECUTION_LIMITS,
    invocation_scopes: DEFAULT_INVOCATION_SCOPES,
    profile_defaults: {
      adapter,
      credential_kind: "bearer",
      enabled: false,
      endpoint: {
        kind: "https",
        origin: "https://ark.cn-beijing.volces.com",
        proxy: null,
      },
      limits: DEFAULT_LIMITS,
      models: [
        model(
          adapter,
          "volcengine-ark",
          "doubao-seedream-5-0-260128",
          "260128",
          "image",
          ["text", "image"],
          ["image"],
          seedreamImageParameterValidator.parameter_schema,
          true,
        ),
        model(
          adapter,
          "volcengine-ark",
          "doubao-seedance-2-0-260128",
          "260128",
          "video",
          ["text", "image"],
          ["video"],
          seedanceVideoParameterValidator.parameter_schema,
          true,
        ),
      ],
      result_origins: [],
    },
    provider_id: "volcengine-ark",
    template_id: "volcengine-ark-media",
    template_version: TEMPLATE_VERSION,
  });
}

const providerTemplates = Object.freeze([
  comfyUiTemplate(),
  dashScopeTemplate(),
  edgeSpeechTemplate(),
  klingTemplate(),
  openAiCompatibleTemplate(),
  openAiImageTemplate(),
  runningHubTemplate(),
  tokenPlanPersonalTemplate(),
  arkAgentPlanTemplate(),
  volcengineArkTemplate(),
  waveSpeedTemplate(),
  ...listLlmProtocolBindings().map(namedLlmTemplate),
  ...listTtsProviderBindings()
    .filter((binding): binding is DirectTtsProtocolBinding =>
      binding.kind === "direct-http" &&
      binding.template_id !== "aliyun-token-plan-personal"
    )
    .map(directTtsTemplate),
].sort((left, right) =>
  left.template_id < right.template_id
    ? -1
    : left.template_id > right.template_id
    ? 1
    : 0
));

const templatesById = new Map(
  providerTemplates.map((template) => [template.template_id, template]),
);

export function listProviderTemplates(): readonly ProviderTemplate[] {
  return providerTemplates;
}

export function providerTemplateById(
  templateId: ProviderTemplateId | string,
): ProviderTemplate {
  const parsed = providerTemplateIdSchema.safeParse(templateId);
  const template = parsed.success
    ? templatesById.get(parsed.data)
    : undefined;
  if (template === undefined) throw new TypeError("Unknown provider template");
  return template;
}
