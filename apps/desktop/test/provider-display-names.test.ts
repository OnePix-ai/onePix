import { describe, expect, it } from "vitest";
import { listProviderTemplates } from "@onepix/provider-adapters";
import { localizedProviderName, providerNameCatalog } from "../src/renderer/src/localization/provider-names.js";
import { providerOptionGroupLabel } from "../src/renderer/src/features/providers/provider-option.js";
import { buildAgentModelOptionGroups } from "../src/renderer/src/features/tasks/agent-model-options.js";

const entry = (provider_id: string, provider_display_name: string, alias = provider_display_name) => ({
  provider_id, provider_display_name, alias, model_id: "same-model", model_display_name: "same-model",
  profile_id: "provider_profile_01j00000000000000000000000", capability: "text" as const, enabled: true, verified: true,
});

describe("provider display names", () => {
  it("covers every shipped template, with a readable name in both locales", () => {
    const templates = listProviderTemplates();
    expect(templates).toHaveLength(38);
    expect(Object.keys(providerNameCatalog).sort()).toEqual(templates.map(t => t.template_id).sort());
    for (const template of templates) {
      expect(localizedProviderName(template, "en-US").trim()).not.toBe("");
      expect(localizedProviderName(template, "zh-CN").trim()).not.toBe("");
    }
  });
  it.each([
    ["deepseek", "DeepSeek", "深度求索"],
    ["moonshot", "Moonshot AI", "月之暗面"],
    ["modelscope", "ModelScope", "魔搭社区"],
    ["kling", "Kling Video", "可灵视频"],
    ["volcengine-ark", "Volcengine Ark Text", "火山方舟文本"],
    ["volcengine-ark", "Volcengine Ark", "火山方舟多媒体"],
    ["volcengine-agent-plan", "火山方舟 Agent Plan", "火山方舟 Agent Plan"],
  ])("localizes the default %s display label by identity", (id, canonical, chinese) => {
    const value = entry(id, canonical);
    expect(providerOptionGroupLabel(value, "zh-CN")).toBe(chinese);
    expect(providerOptionGroupLabel(value, "en-US")).toBe(id === "volcengine-agent-plan" ? "Volcengine Ark Agent Plan" : canonical);
    expect(value.alias).toBe(canonical);
  });

  it("uses the Bailian name for new, historical and numbered Qwen defaults", () => {
    const template = listProviderTemplates().find(t=>t.template_id==="alibaba-qwen")!;
    expect(localizedProviderName(template, "zh-CN")).toBe("阿里云百炼");
    for (const name of ["Alibaba Qwen","Alibaba Qwen (Model Studio)","阿里云百炼 · 千问文本与视觉"]) {
      expect(providerOptionGroupLabel(entry("alibaba-qwen",name,name+" 2"),"zh-CN")).toBe("阿里云百炼 2");
      expect(providerOptionGroupLabel(entry("alibaba-qwen",name),"en-US")).toBe("Alibaba Cloud Model Studio");
      expect(providerOptionGroupLabel(entry("alibaba-qwen",name,"我的千问"),"zh-CN")).toBe("我的千问");
    }
  });

  it("preserves custom aliases and unknown providers in both languages", () => {
    for (const locale of ["zh-CN", "en-US"] as const) {
      expect(providerOptionGroupLabel(entry("deepseek", "DeepSeek", "我的专线"), locale)).toBe("我的专线");
      expect(providerOptionGroupLabel(entry("custom-provider", "Custom AI", ""), locale)).toBe("Custom AI");
      expect(providerOptionGroupLabel(entry("custom-provider", "DeepSeek", ""), locale)).toBe("DeepSeek");
      expect(providerOptionGroupLabel(entry("openai", "DeepSeek", ""), locale)).toBe("DeepSeek");
      expect(providerOptionGroupLabel(entry("openai", "OpenAI"), locale)).toBe("OpenAI");
      expect(providerOptionGroupLabel(entry("minimax", "MiniMax"), locale)).toBe("MiniMax");
    }
  });

  it("localizes automatically numbered defaults and names saved in either language", () => {
    expect(providerOptionGroupLabel(entry("deepseek", "DeepSeek", "DeepSeek 2"), "zh-CN")).toBe("深度求索 2");
    expect(providerOptionGroupLabel(entry("deepseek", "DeepSeek", "深度求索 3"), "en-US")).toBe("DeepSeek 3");
    expect(providerOptionGroupLabel(entry("deepseek", "DeepSeek", "DeepSeek production"), "zh-CN")).toBe("DeepSeek production");
  });

  it("applies the same label rule to Agent model groups without rewriting IDs", () => {
    const value = { ...entry("moonshot", "Moonshot AI"), capabilities: ["text" as const] };
    const groups = buildAgentModelOptionGroups([value], "text", false, "zh-CN");
    expect(groups[0]?.label).toBe("月之暗面");
    expect(groups[0]?.options[0]?.selection).toMatchObject({ provider_id: "moonshot", model_id: "same-model" });
  });
});
