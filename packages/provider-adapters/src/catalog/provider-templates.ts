import {
  providerTemplateIdSchema,
  providerTemplateSchema,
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

const BUILT_IN_VERSION = "1.0.0";
const TEMPLATE_VERSION = 1;
const DEFAULT_LIMITS = {
  concurrency: 2,
  connect_timeout_ms: 5_000,
  first_byte_timeout_ms: 30_000,
  idle_timeout_ms: 30_000,
  max_attempts: 3,
  retry_base_delay_ms: 250,
  retry_max_delay_ms: 5_000,
  total_timeout_ms: 60_000,
} as const;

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
      { kind: "origin", name: "origin" },
      {
        default: "http",
        kind: "enum",
        name: "progress",
        options: ["http", "websocket"],
      },
    ],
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
    editable_fields: [],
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
    editable_fields: [],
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

function klingTemplate(): ProviderTemplate {
  const adapter = { id: "kling-video", version: BUILT_IN_VERSION } as const;
  return providerTemplateSchema.parse({
    capabilities: ["video"],
    display_name: "Kling Video",
    editable_fields: [],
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
      { kind: "origin", name: "origin" },
      { kind: "model-id", name: "model_id" },
    ],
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

function openAiImageTemplate(): ProviderTemplate {
  const adapter = { id: "openai-image", version: BUILT_IN_VERSION } as const;
  return providerTemplateSchema.parse({
    capabilities: ["image"],
    display_name: "OpenAI Image",
    editable_fields: [],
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
    editable_fields: [],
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
    editable_fields: [],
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
  volcengineArkTemplate(),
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
