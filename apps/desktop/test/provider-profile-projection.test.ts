import type { SafeProviderProfileV4 } from "@onepix/model-ports";
import {
  createProfileFromTemplate,
  parseTokenPlanOpenAiModelCatalog,
  providerTemplateById,
} from "@onepix/provider-adapters";
import { describe, expect, it } from "vitest";

import { sanitizeProviderProfileForRenderer } from "../src/main/provider-profile-projection.js";

function project(templateId: string, models?: SafeProviderProfileV4["models"]) {
  const template = providerTemplateById(templateId);
  const profile = createProfileFromTemplate({
    alias: template.display_name,
    profile_id: "provider_profile_01j00000000000000000000000",
    template_id: template.template_id,
  });
  return sanitizeProviderProfileForRenderer(
    models === undefined ? profile : { ...profile, models },
    template,
  );
}

describe("provider result origin projection", () => {
  it.each([
    ["dashscope-media", ["https://dashscope-result.oss-cn-hangzhou.aliyuncs.com", "https://dashscope.aliyuncs.com"], true],
    ["kling-video", ["https://api-beijing.klingai.com", "https://cdn.klingai.com"], true],
    ["volcengine-ark-media", ["https://ark.cn-beijing.volces.com"], true],
    ["volcengine-agent-plan", ["https://ark.cn-beijing.volces.com"], true],
    ["wavespeed", ["https://static.wavespeed.ai"], false],
    ["runninghub", ["https://rh-images.xiaoyaoyou.com"], false],
  ] as const)("describes the origins accepted for %s", (templateId, origins, providerManaged) => {
    expect(project(templateId).result_sources).toEqual({
      origins,
      provider_managed: providerManaged,
    });
  });

  it.each([
    "openai-compatible", "openai", "azure-openai", "openai-image",
    "azure-ai-speech", "edge-speech", "comfyui-local", "aliyun-token-plan-personal",
  ])("omits result sources for %s without a download-capable model", (templateId) => {
    expect(project(templateId)).not.toHaveProperty("result_sources");
  });

  it("uses Ark Agent Plan's configured models to determine whether results are downloaded", () => {
    const template = providerTemplateById("volcengine-agent-plan");
    const models = template.profile_defaults.models.filter((model) =>
      model.capabilities.includes("image"),
    );

    expect(project(template.template_id, models)).not.toHaveProperty("result_sources");
  });

  it("includes Token Plan speech results that can use a download URL", () => {
    const models = parseTokenPlanOpenAiModelCatalog(new TextEncoder().encode(JSON.stringify({
      object: "list",
      data: [{ object: "model", id: "qwen-audio-3.0-tts-plus" }],
    })));

    expect(project("aliyun-token-plan-personal", models).result_sources).toEqual({
      origins: [
        "https://dashscope-result.oss-cn-hangzhou.aliyuncs.com",
        "https://token-plan.cn-beijing.maas.aliyuncs.com",
      ],
      provider_managed: true,
    });
  });

  it("shows Bailian result sources for eligible speech-only profiles and omits them for ASR", () => {
    const template = providerTemplateById("dashscope-media");
    const base = createProfileFromTemplate({
      alias: "Bailian", profile_id: "provider_profile_01j00000000000000000000000", template_id: template.template_id,
    });
    const workspace = "https://ws-speech.cn-beijing.maas.aliyuncs.com";
    const sources = (id: string, origin: string) => sanitizeProviderProfileForRenderer({
      ...base,
      endpoint: { kind: "https", proxy: null, origin },
      models: base.models.filter(model => model.model_id === id),
    }, template).result_sources;
    expect(sources("qwen-audio-3.1-tts-plus", workspace)).toEqual({
      origins: ["https://dashscope-result.oss-cn-hangzhou.aliyuncs.com", workspace],
      provider_managed: true,
    });
    expect(sources("qwen-audio-3.1-tts-plus", "https://dashscope.aliyuncs.com")).toBeUndefined();
    expect(sources("qwen-audio-3.0-asr-flash", workspace)).toBeUndefined();
  });

  it("preserves captured origin settings while projecting the real RunningHub result host", () => {
    const result = project("runninghub");

    expect(result.result_origins).toEqual(["https://www.runninghub.cn"]);
    expect(result.result_sources?.origins).toEqual(["https://rh-images.xiaoyaoyou.com"]);
  });
});
